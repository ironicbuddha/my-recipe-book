import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

import matter from 'gray-matter';
import MarkdownIt from 'markdown-it';

export const CONTENT_TYPES = [
  'recipe',
  'ingredient',
  'technique',
  'principle',
  'experiment',
] as const;
export type ContentType = (typeof CONTENT_TYPES)[number];
export type KnowledgeType = Exclude<ContentType, 'recipe' | 'experiment'>;

type Frontmatter = Record<string, unknown>;

type SourceRecord = {
  body: string;
  bodyStartLine: number;
  data: Frontmatter;
  filePath: string;
  relativePath: string;
};

export type ContentReference = {
  identity: string;
  line: number;
  version?: number;
};

export type LibraryEntry = {
  basisIngredient?: string;
  basisQuantityG?: number;
  backlinks: string[];
  body: string;
  corrections: string[];
  date?: string;
  href?: string;
  identity: string;
  references: ContentReference[];
  subjectLabel?: string;
  sourcePath: string;
  title: string;
  tags: string[];
  type: ContentType;
  version?: number;
  yieldText?: string;
};

export type RecipeEntry = Omit<
  LibraryEntry,
  'date' | 'href' | 'type' | 'version'
> & {
  date: string;
  href: string;
  type: 'recipe';
  version: number;
};

export type CulinaryLibrary = {
  entries: LibraryEntry[];
  knowledge: LibraryEntry[];
  publisherRoutes: PublisherRoute[];
  recipes: RecipeEntry[];
  retirements: IdentityRetirement[];
  root: string;
};

export type IdentityRetirement = {
  retiredIdentity: string;
  survivor: string;
};

export type PublisherRoute =
  | {
      destination: string;
      source: string;
      type: 'redirect';
    }
  | {
      recipe: string;
      source: string;
      type: 'withdrawal';
    };

export class ContentValidationError extends Error {
  constructor(readonly diagnostics: string[]) {
    super(diagnostics.join('\n'));
    this.name = 'ContentValidationError';
  }
}

const DIRECTORY_TYPE: Record<string, ContentType> = {
  experiments: 'experiment',
  ingredients: 'ingredient',
  principles: 'principle',
  recipes: 'recipe',
  techniques: 'technique',
};
const IDENTITY_PATTERN =
  /^(recipe|ingredient|technique|principle|experiment)\/[a-z0-9]+(?:-[a-z0-9]+)*$/u;
const REF_PATTERN =
  /\[([^\]]+)\]\(ref:([a-z]+\/[a-z0-9]+(?:-[a-z0-9]+)*)(?:@(\d+))?\)/gu;
const RECIPE_FRONTMATTER = new Set([
  'title',
  'date',
  'identity',
  'version',
  'yield',
  'scale_basis',
  'tags',
]);
const EXPERIMENT_FRONTMATTER = new Set([
  'title',
  'date',
  'identity',
  'status',
  'primary_subject',
  'corrects',
]);
const DISH_TAGS = new Set([
  'dish-main-course',
  'dish-side-dish',
  'dish-dessert',
  'dish-breakfast',
  'dish-appetizer',
  'dish-soup',
  'dish-sauce',
]);

/** Loads the eligible, identity-addressed publication library from a repository root. */
export function loadLibrary(
  root = process.env.CULINARY_LIBRARY_ROOT ?? process.cwd(),
): CulinaryLibrary {
  if (
    !fs.existsSync(root) ||
    fs.realpathSync(root) !== fs.realpathSync(process.cwd()) ||
    process.env.CULINARY_LIBRARY_PREVIOUS_ROOT
  ) {
    return loadLibrarySources(root);
  }

  const git = (args: string[]) => spawnSync('git', args, { cwd: root });
  if (git(['rev-parse', '--verify', 'HEAD']).status !== 0) {
    return loadLibrarySources(root);
  }
  let revision = 'HEAD';
  if (
    git(['diff', '--quiet']).status === 0 &&
    git(['diff', '--cached', '--quiet']).status === 0
  ) {
    // Compare a merge with the reviewed branch containing its draft history.
    if (git(['rev-parse', '--verify', 'HEAD^2']).status === 0) {
      revision = 'HEAD^2';
    } else if (git(['rev-parse', '--verify', 'HEAD^']).status === 0) {
      revision = 'HEAD^';
    } else {
      return loadLibrarySources(root);
    }
  }
  const previousRoot = fs.mkdtempSync(
    path.join(os.tmpdir(), 'culinary-prior-'),
  );
  try {
    const archive = spawnSync(
      'git',
      [
        'archive',
        revision,
        '*.md',
        'records/migrations/legacy-sources',
        'publisher',
      ],
      {
        cwd: root,
        maxBuffer: 256 * 1024 * 1024,
      },
    );
    if (archive.status !== 0) {
      throw new Error(`Cannot read culinary prior revision ${revision}`);
    }
    const extract = spawnSync('tar', ['-x', '-C', previousRoot], {
      input: archive.stdout,
    });
    if (extract.status !== 0) {
      throw new Error(`Cannot extract culinary prior revision ${revision}`);
    }
    process.env.CULINARY_LIBRARY_PREVIOUS_ROOT = previousRoot;
    return loadLibrarySources(root);
  } finally {
    delete process.env.CULINARY_LIBRARY_PREVIOUS_ROOT;
    fs.rmSync(previousRoot, { recursive: true, force: true });
  }
}

function loadLibrarySources(root: string): CulinaryLibrary {
  const diagnostics: string[] = [];
  const sourceRecords = readSourceRecords(root, diagnostics);
  const inventories = readInventories(root, diagnostics);
  const promotions = readPromotions(root, diagnostics);
  const curations = readCurations(
    root,
    sourceRecords,
    inventories,
    diagnostics,
  );
  const retirements = readRetirements(root, diagnostics);
  const publisherRoutes = readPublisherRoutes(root, diagnostics);
  const entriesByIdentity = new Map<string, LibraryEntry[]>();
  const recipeVersions = new Map<string, LibraryEntry>();
  const canonicalRecipes = new Map<string, LibraryEntry>();
  const eligible: LibraryEntry[] = [];

  for (const source of sourceRecords) {
    const expectedType =
      DIRECTORY_TYPE[source.relativePath.split(path.sep)[0] ?? ''];
    const identity = stringValue(source.data.identity);

    // Legacy files deliberately have no stable identity and are excluded until migration.
    if (!identity) {
      continue;
    }

    validateIdentity(source, expectedType, identity, diagnostics);
    if (retirements.has(identity)) {
      diagnostics.push(
        `${source.relativePath}: retired identity ${identity} is permanently reserved`,
      );
      continue;
    }
    const entry = makeEntry(source, expectedType, identity, diagnostics);
    const identityEntries = entriesByIdentity.get(identity) ?? [];
    if (expectedType === 'recipe') {
      const exactIdentity = recipeVersionIdentity(entry);
      if (exactIdentity && recipeVersions.has(exactIdentity)) {
        diagnostics.push(
          `${source.relativePath}: Recipe Version ${exactIdentity} is not unique`,
        );
        continue;
      }
      if (exactIdentity) {
        recipeVersions.set(exactIdentity, entry);
      }
      if (!isUnpublishedRecipe(source.relativePath)) {
        const canonical = canonicalRecipes.get(identity);
        if (canonical) {
          diagnostics.push(
            `${source.relativePath}: Recipe ${identity} has more than one Canonical Recipe`,
          );
        } else {
          canonicalRecipes.set(identity, entry);
        }
      }
    } else if (identityEntries.length > 0) {
      diagnostics.push(
        `${source.relativePath}: identity ${identity} is not unique`,
      );
      continue;
    }
    entriesByIdentity.set(identity, [...identityEntries, entry]);
    entriesByIdentity.set(identity, [...identityEntries, entry]);

    if (expectedType === 'recipe') {
      recipeVersions.set(`${identity}@${entry.version ?? 0}`, entry);
      validateRecipe(source, diagnostics);
      if (
        !isUnpublishedRecipe(source.relativePath) &&
        (isApprovedRecipe(entry, inventories) ||
          isPromotedRecipe(entry, promotions))
      ) {
        eligible.push(entry);
      }
    } else if (
      expectedType === 'ingredient' ||
      expectedType === 'technique' ||
      expectedType === 'principle'
    ) {
      validateKnowledge(source, entry, curations, diagnostics);
      if (curations.has(identity)) {
        eligible.push(entry);
      }
    } else if (expectedType === 'experiment') {
      validateExperiment(source, diagnostics);
      if (source.data.status === 'completed') {
        eligible.push(entry);
      }
    }
  }

  validateInventorySources(inventories, diagnostics);
  validateExperiments(
    sourceRecords,
    entriesByIdentity,
    recipeVersions,
    retirements,
    diagnostics,
  );
  validatePromotions(
    promotions,
    sourceRecords,
    canonicalRecipes,
    recipeVersions,
    inventories,
    diagnostics,
  );
  validateRetirements(retirements, entriesByIdentity, eligible, diagnostics);
  validateReferences(
    entriesByIdentity,
    recipeVersions,
    retirements,
    diagnostics,
  );
  validateRetiredStructuredReferences(sourceRecords, retirements, diagnostics);
  validatePriorCompletedEvidence(sourceRecords, diagnostics);
  validatePublisherRoutes(
    publisherRoutes,
    canonicalRecipes,
    recipeVersions,
    inventories,
    eligible,
    diagnostics,
  );

  if (diagnostics.length > 0) {
    throw new ContentValidationError(diagnostics);
  }

  const backlinks = new Map<string, Set<string>>();
  for (const entry of eligible) {
    for (const reference of entry.references) {
      if (!backlinks.has(reference.identity)) {
        backlinks.set(reference.identity, new Set());
      }
      backlinks.get(reference.identity)?.add(entry.identity);
    }
  }

  const correctionNotices = new Map<string, string[]>();
  for (const entry of eligible.filter(
    (candidate) => candidate.type === 'experiment',
  )) {
    const source = sourceRecords.find(
      (candidate) => candidate.relativePath === entry.sourcePath,
    );
    const corrected = source && stringValue(source.data.corrects);
    if (corrected) {
      correctionNotices.set(corrected, [
        ...(correctionNotices.get(corrected) ?? []),
        entry.identity,
      ]);
    }
  }
  const withBacklinks = eligible.map((entry) => ({
    ...entry,
    backlinks: [...(backlinks.get(entry.identity) ?? [])].sort(),
    corrections: [...(correctionNotices.get(entry.identity) ?? [])].sort(),
    href: routeFor(entry.identity),
  }));
  const recipes: RecipeEntry[] = withBacklinks
    .filter((entry) => entry.type === 'recipe')
    .map((entry) => ({
      ...entry,
      date: entry.date ?? '',
      href: entry.href ?? routeFor(entry.identity),
      type: 'recipe' as const,
      version: entry.version ?? 0,
    }))
    .sort(
      (left, right) =>
        right.date.localeCompare(left.date) ||
        left.title.localeCompare(right.title),
    );

  return {
    entries: withBacklinks,
    knowledge: withBacklinks.filter(
      (entry) => entry.type !== 'recipe' && entry.type !== 'experiment',
    ),
    publisherRoutes,
    recipes,
    retirements: [...retirements.values()].map(
      ({ retiredIdentity, survivor }) => ({
        retiredIdentity,
        survivor,
      }),
    ),
    root,
  };
}

export function renderContent(
  body: string,
  library: CulinaryLibrary,
  presentation: {
    inline?: boolean;
    methodStart?: number;
    tableLabels?: boolean;
  } = {},
): string {
  const published = new Set(library.entries.map((entry) => entry.identity));
  const publishedRecipeVersions = new Set(
    library.entries
      .filter((entry) => entry.type === 'recipe')
      .flatMap((entry) =>
        entry.version === undefined
          ? []
          : [`${entry.identity}@${entry.version}`],
      ),
  );
  const renderer = new MarkdownIt({ linkify: true, typographer: true });
  let nextMethodStep = presentation.methodStart;
  renderer.renderer.rules.ordered_list_open = (
    tokens,
    index,
    options,
    _env,
    self,
  ) => {
    if (nextMethodStep !== undefined && tokens[index]?.level === 0) {
      tokens[index]?.attrSet('start', String(nextMethodStep));
      for (let cursor = index + 1; cursor < tokens.length; cursor += 1) {
        const token = tokens[cursor];
        if (token?.type === 'ordered_list_close' && token.level === 0) break;
        if (token?.type === 'list_item_open' && token.level === 1)
          nextMethodStep += 1;
      }
    }
    return self.renderToken(tokens, index, options);
  };
  if (presentation.tableLabels) {
    let headers: string[] = [];
    let column = 0;
    renderer.renderer.rules.thead_open = (
      tokens,
      index,
      options,
      _env,
      self,
    ) => {
      headers = [];
      for (let cursor = index + 1; cursor < tokens.length; cursor += 1) {
        if (tokens[cursor]?.type === 'thead_close') break;
        if (tokens[cursor]?.type === 'inline')
          headers.push(tokens[cursor]?.content ?? '');
      }
      return self.renderToken(tokens, index, options);
    };
    renderer.renderer.rules.tr_open = (tokens, index, options, _env, self) => {
      column = 0;
      return self.renderToken(tokens, index, options);
    };
    renderer.renderer.rules.td_open = (tokens, index, options, _env, self) => {
      tokens[index]?.attrSet('data-label', headers[column++] ?? '');
      return self.renderToken(tokens, index, options);
    };
  }
  renderer.renderer.rules.heading_open = (
    tokens,
    index,
    options,
    _env,
    self,
  ) => {
    const title = tokens[index + 1]?.content ?? '';
    if (tokens[index]?.tag === 'h2' && /^PHASE [A-Z]+ — .+$/u.test(title)) {
      tokens[index]?.attrSet('id', phaseHeadingId(title));
    }
    return self.renderToken(tokens, index, options);
  };
  renderer.renderer.rules.table_open = (tokens, index, options, _env, self) => {
    const headers: string[] = [];
    for (let cursor = index + 1; cursor < tokens.length; cursor += 1) {
      const token = tokens[cursor];
      if (token?.type === 'thead_close') break;
      if (token?.type === 'inline') headers.push(token.content);
    }
    if (headers[0] === 'Symptom') {
      tokens[index]?.attrJoin('class', 'table--failure-modes');
    } else if (headers[0] === 'Key' && headers[1] === 'Ingredient') {
      tokens[index]?.attrJoin('class', 'table--ingredient-uses');
    } else if (headers[0] === 'Technique') {
      tokens[index]?.attrJoin('class', 'table--technique-applications');
    }
    return self.renderToken(tokens, index, options);
  };
  const resolved = body.replace(
    REF_PATTERN,
    (_match, label: string, identity: string, version: string | undefined) => {
      const isPublished =
        version === undefined
          ? published.has(identity)
          : publishedRecipeVersions.has(`${identity}@${version}`);
      return isPublished ? `[${label}](${routeFor(identity)})` : label;
    },
  );
  return presentation.inline
    ? renderer.renderInline(resolved)
    : renderer.render(resolved);
}

export function routeFor(identity: string): string {
  const [type, key] = identity.split('/');
  const plural = `${type}s`;
  return `/${plural}/${key}/`;
}

export function phaseHeadingId(value: string): string {
  return value
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, '-')
    .replace(/^-+|-+$/gu, '');
}

/** Returns publisher-owned permanent redirects for retired public identities. */
export function retirementRedirects(
  root = process.env.CULINARY_LIBRARY_ROOT ?? process.cwd(),
): Record<string, { destination: string; status: 301 }> {
  return Object.fromEntries(
    loadLibrary(root).retirements.map((retirement) => [
      routeFor(retirement.retiredIdentity),
      { destination: routeFor(retirement.survivor), status: 301 },
    ]),
  );
}

/** Returns publisher-owned permanent redirects for former Recipe routes. */
export function publisherRedirects(
  root = process.env.CULINARY_LIBRARY_ROOT ?? process.cwd(),
): Record<string, { destination: string; status: 301 }> {
  return Object.fromEntries(
    loadLibrary(root)
      .publisherRoutes.filter(
        (route): route is Extract<PublisherRoute, { type: 'redirect' }> =>
          route.type === 'redirect',
      )
      .map((route) => [
        route.source,
        { destination: routeFor(route.destination), status: 301 },
      ]),
  );
}

/** Returns former Recipe paths that Vercel must serve with HTTP 410. */
export function withdrawalRoutes(
  root = process.env.CULINARY_LIBRARY_ROOT ?? process.cwd(),
): string[] {
  return loadLibrary(root)
    .publisherRoutes.filter(
      (route): route is Extract<PublisherRoute, { type: 'withdrawal' }> =>
        route.type === 'withdrawal',
    )
    .map((route) => route.source);
}

function readSourceRecords(
  root: string,
  diagnostics: string[],
): SourceRecord[] {
  const rootRecords = Object.keys(DIRECTORY_TYPE).flatMap((directory) => {
    const absoluteDirectory = path.join(root, directory);
    if (!fs.existsSync(absoluteDirectory)) {
      return [];
    }

    return fs
      .readdirSync(absoluteDirectory, { withFileTypes: true })
      .filter(
        (item) =>
          item.isFile() &&
          item.name.endsWith('.md') &&
          item.name !== 'README.md',
      )
      .sort((left, right) => left.name.localeCompare(right.name))
      .map((item) =>
        readRecord(root, path.join(directory, item.name), diagnostics),
      );
  });
  const recipeHistory = ['recipes/drafts', 'recipes/superseded'].flatMap(
    (directory) => {
      const absoluteDirectory = path.join(root, directory);
      return fs.existsSync(absoluteDirectory)
        ? readMarkdownFiles(absoluteDirectory).map((filePath) =>
            readRecord(root, path.relative(root, filePath), diagnostics),
          )
        : [];
    },
  );
  return [...rootRecords, ...recipeHistory];
}

function readPublisherRoutes(
  root: string,
  diagnostics: string[],
): PublisherRoute[] {
  const relativePath = 'publisher/recipe-routes.json';
  const filePath = path.join(root, relativePath);
  if (!fs.existsSync(filePath)) {
    return [];
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    diagnostics.push(
      `${relativePath}: publisher route registry must be valid JSON`,
    );
    return [];
  }
  if (!isRecord(parsed) || !Array.isArray(parsed.routes)) {
    diagnostics.push(
      `${relativePath}: publisher route registry requires a routes array`,
    );
    return [];
  }

  const routes: PublisherRoute[] = [];
  for (const [index, route] of parsed.routes.entries()) {
    const source = isRecord(route) ? stringValue(route.source) : undefined;
    const type = isRecord(route) ? stringValue(route.type) : undefined;
    if (!source || !isRecipeRoute(source)) {
      diagnostics.push(
        `${relativePath}:${index + 1}: publisher route source must be a /recipes/<slug>/ path`,
      );
      continue;
    }
    if (type === 'redirect') {
      const destination = stringValue(route.destination);
      if (!destination || !isRecipeIdentity(destination)) {
        diagnostics.push(
          `${relativePath}:${index + 1}: publisher redirect destination must be a Recipe identity`,
        );
        continue;
      }
      routes.push({ destination, source, type });
      continue;
    }
    if (type === 'withdrawal') {
      const recipe = stringValue(route.recipe);
      if (!recipe || !isRecipeIdentity(recipe)) {
        diagnostics.push(
          `${relativePath}:${index + 1}: publisher withdrawal recipe must be a Recipe identity`,
        );
        continue;
      }
      routes.push({ recipe, source, type });
      continue;
    }
    diagnostics.push(
      `${relativePath}:${index + 1}: publisher route type must be redirect or withdrawal`,
    );
  }
  return routes;
}

function readRecord(
  root: string,
  relativePath: string,
  diagnostics: string[],
): SourceRecord {
  const filePath = path.join(root, relativePath);
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed = matter(raw);
    const body = parsed.content.trim();
    const firstBodyCharacter = parsed.content.search(/\S/u);
    const bodyStart =
      raw.indexOf(parsed.content) + Math.max(firstBodyCharacter, 0);
    return {
      body,
      bodyStartLine: raw.slice(0, bodyStart).split(/\r?\n/u).length,
      data: parsed.data,
      filePath,
      relativePath,
    };
  } catch (error) {
    diagnostics.push(
      `${relativePath}: cannot parse frontmatter (${messageOf(error)})`,
    );
    return { body: '', bodyStartLine: 1, data: {}, filePath, relativePath };
    return { body: '', bodyStartLine: 1, data: {}, filePath, relativePath };
  }
}

function makeEntry(
  source: SourceRecord,
  type: ContentType,
  identity: string,
  diagnostics: string[],
): LibraryEntry {
  const title = stringValue(source.data.title);
  if (!title) {
    diagnostics.push(`${source.relativePath}: title is required`);
  }
  const version = positiveInteger(source.data.version);
  if (type === 'recipe' && version === undefined) {
    diagnostics.push(
      `${source.relativePath}: recipe version must be a positive integer`,
    );
  }
  const date = dateValue(source.data.date);
  if (type === 'recipe' && !date) {
    diagnostics.push(`${source.relativePath}: recipe date must be YYYY-MM-DD`);
  }

  return {
    basisIngredient: isRecord(source.data.scale_basis)
      ? stringValue(source.data.scale_basis.ingredient)
      : undefined,
    basisQuantityG:
      isRecord(source.data.scale_basis) &&
      positiveNumber(source.data.scale_basis.quantity_g)
        ? source.data.scale_basis.quantity_g
        : undefined,
    backlinks: [],
    body: source.body,
    corrections: [],
    date,
    identity,
    references: referencesIn(source.body, source.bodyStartLine),
    subjectLabel:
      type === 'experiment'
        ? primarySubjectLabel(source.data.primary_subject)
        : undefined,
    sourcePath: source.relativePath,
    tags: stringArray(source.data.tags),
    title: title ?? '',
    type,
    version,
    yieldText: stringValue(source.data.yield),
  };
}

function validateIdentity(
  source: SourceRecord,
  expectedType: ContentType,
  identity: string,
  diagnostics: string[],
): void {
  if (!IDENTITY_PATTERN.test(identity)) {
    diagnostics.push(
      `${source.relativePath}: identity ${identity} violates the typed identity rule`,
    );
    return;
  }
  if (!identity.startsWith(`${expectedType}/`)) {
    diagnostics.push(
      `${source.relativePath}: identity ${identity} has type mismatched with ${expectedType}`,
    );
  }
}

type InventoryRow = {
  approved: boolean;
  identity: string;
  oldVersion?: string;
  snapshot?: string;
  source: string;
  version: number;
  disposition: string;
};

type PromotionRecord = {
  acceptedOn?: string;
  acceptedBy?: string;
  filePath: string;
  recipe?: string;
  rationale?: string;
  shortcomings?: string;
  supportingExperiments: string[];
  version?: number;
};

function readInventories(root: string, diagnostics: string[]): InventoryRow[] {
  const directory = path.join(root, 'records/migrations');
  if (!fs.existsSync(directory)) {
    return [];
  }
  return readMarkdownFiles(directory).flatMap((filePath) => {
    const relativePath = path.relative(root, filePath);
    const source = readRecord(root, relativePath, diagnostics);
    if (source.data.record_type !== 'grandfathering-inventory') {
      diagnostics.push(
        `${relativePath}: migration record must declare grandfathering-inventory`,
      );
      return [];
    }
    const approved = Boolean(
      stringValue(source.data.approved_by) &&
      dateValue(source.data.approved_on),
    );
    if (!approved) {
      diagnostics.push(
        `${relativePath}: grandfathering inventory needs Curator and approval date`,
      );
    }
    return parseTable(source.body.split(/^## /mu)[0] ?? '').flatMap((row) => {
      const sourceFile = unquoteCode(row['Source file']);
      const snapshot = unquoteCode(row['Evidence snapshot']);
      const identity = row.Recipe;
      const version = positiveIntegerText(row['Mapped version']);
      if (
        !sourceFile ||
        !identity ||
        version === undefined ||
        !row.Disposition
      ) {
        diagnostics.push(
          `${relativePath}: invalid grandfathering inventory row`,
        );
        return [];
      }
      return [
        {
          approved,
          identity,
          oldVersion: row['Old version'],
          snapshot,
          source: sourceFile,
          version,
          disposition: row.Disposition,
        },
      ];
    });
  });
}

function readPromotions(
  root: string,
  diagnostics: string[],
): PromotionRecord[] {
  const directory = path.join(root, 'records/promotions');
  if (!fs.existsSync(directory)) {
    return [];
  }
  return readMarkdownFiles(directory).map((filePath) => {
    const relativePath = path.relative(root, filePath);
    const source = readRecord(root, relativePath, diagnostics);
    const record: PromotionRecord = {
      acceptedBy: stringValue(source.data.accepted_by),
      acceptedOn: dateValue(source.data.accepted_on),
      filePath: relativePath,
      rationale: sectionBody(source.body, 'Rationale'),
      recipe: stringValue(source.data.recipe),
      shortcomings: sectionBody(source.body, 'Known Shortcomings'),
      supportingExperiments: stringArray(source.data.supporting_experiments),
      version: positiveInteger(source.data.version),
    };
    if (source.data.record_type !== 'promotion') {
      diagnostics.push(`${relativePath}: record_type must be promotion`);
    }
    if (
      !isIdentityOfType(record.recipe, 'recipe') ||
      record.version === undefined
    ) {
      diagnostics.push(
        `${relativePath}: Promotion requires an exact Recipe Version`,
      );
    }
    if (
      !record.acceptedBy ||
      !record.acceptedOn ||
      !record.rationale ||
      !record.shortcomings
    ) {
      diagnostics.push(
        `${relativePath}: Promotion requires accepting Curator, date, Rationale, and Known Shortcomings`,
      );
    }
    // The requester waived trial evidence only for issue 61's first version.
    const hasIssue61Waiver =
      record.recipe === 'recipe/oven-braised-beef-chilli-with-black-beans' &&
      record.version === 1 &&
      source.data.trial_waiver === 'issue-61';
    if (record.supportingExperiments.length === 0 && !hasIssue61Waiver) {
      diagnostics.push(
        `${relativePath}: Promotion requires supporting Completed Experiments`,
      );
    }
    for (const identity of record.supportingExperiments) {
      if (!isIdentityOfType(identity, 'experiment')) {
        diagnostics.push(
          `${relativePath}: supporting_experiments must contain Experiment identities`,
        );
      }
    }
    return record;
  });
}

function readCurations(
  root: string,
  sourceRecords: SourceRecord[],
  inventories: InventoryRow[],
  diagnostics: string[],
): Map<string, SourceRecord> {
  const directory = path.join(root, 'records/curation');
  if (!fs.existsSync(directory)) {
    return new Map();
  }
  const curations = new Map<string, SourceRecord>();
  const evidenceSourcesByRecipe = curationEvidenceSources(
    root,
    sourceRecords,
    inventories,
    diagnostics,
  );
  for (const filePath of readMarkdownFiles(directory)) {
    const relativePath = path.relative(root, filePath);
    const record = readRecord(root, relativePath, diagnostics);
    if (record.data.record_type === 'identity-retirement') {
      continue;
    }
    const subject = stringValue(record.data.subject);
    const candidate = stringValue(record.data.candidate);
    const curator = stringValue(record.data.decided_by);
    const date = dateValue(
      frontmatterScalar(record.filePath, 'decided_on') ??
        record.data.decided_on,
    );
    if (
      record.data.record_type !== 'curation' ||
      !candidate ||
      !curator ||
      !date
    ) {
      diagnostics.push(
        `${relativePath}: Curation requires candidate, Curator, and decision date`,
      );
      continue;
    }
    const evidenceSources = record.data.evidence_sources;
    if (
      !Array.isArray(evidenceSources) ||
      evidenceSources.length === 0 ||
      evidenceSources.some(
        (source) =>
          typeof source !== 'string' || !evidenceSourcesByRecipe.has(source),
      )
    ) {
      diagnostics.push(
        record.data.decision === 'retire-candidate'
          ? `${relativePath}: retire-candidate Curation evidence_sources must contain exact Recipe Versions`
          : `${relativePath}: Curation evidence_sources must resolve to exact Recipe observations or approved legacy mappings`,
      );
    } else if (
      (record.data.decision === 'retire-candidate'
        ? !hasHistoricalCurationExemption(record)
        : evidenceSources.some(
            (source) => evidenceSourcesByRecipe.get(source)?.isLegacyMapping,
          )) &&
      evidenceSources.some(
        (source) =>
          !evidenceSourcesByRecipe
            .get(source)
            ?.observations.has(candidate.replace(/^candidate\//u, '')),
      )
    ) {
      diagnostics.push(
        record.data.decision === 'retire-candidate'
          ? `${relativePath}: retire-candidate Curation evidence_sources must observe the candidate`
          : `${relativePath}: Curation evidence_sources must observe the candidate`,
      );
    }
    if (record.data.decision === 'merge-alias') {
      if (
        !stringValue(record.data.survivor) ||
        !stringValue(record.data.alias)
      ) {
        diagnostics.push(
          `${relativePath}: merge-alias Curation requires survivor and alias`,
        );
      }
      continue;
    }
    if (record.data.decision === 'retire-candidate') {
      if (!stringValue(record.data.retirement_reason)) {
        diagnostics.push(
          `${relativePath}: retire-candidate Curation requires retirement_reason`,
        );
      }
      const label = stringValue(record.data.candidate_label);
      if (!label || !candidateMatchesLabel(candidate, label)) {
        diagnostics.push(
          `${relativePath}: retire-candidate Curation candidate must agree with candidate_label`,
        );
      }
      if (
        !hasNonemptySection(record.body, 'Evidence') ||
        !hasNonemptySection(record.body, 'Rationale')
      ) {
        diagnostics.push(
          `${relativePath}: retire-candidate Curation requires non-empty Evidence and Rationale sections`,
        );
      }
      continue;
    }
    if (record.data.decision !== 'establish-subject' || !subject) {
      diagnostics.push(`${relativePath}: invalid Curation decision`);
      continue;
    }
    if (curations.has(subject)) {
      diagnostics.push(
        `${relativePath}: multiple Curation records establish ${subject}`,
      );
      continue;
    }
    curations.set(subject, record);
  }
  return curations;
}

function readRetirements(
  root: string,
  diagnostics: string[],
): Map<string, IdentityRetirement> {
  const directory = path.join(root, 'records/curation');
  if (!fs.existsSync(directory)) {
    return new Map();
  }
  const retirements = new Map<string, IdentityRetirement>();
  for (const filePath of readMarkdownFiles(directory)) {
    const relativePath = path.relative(root, filePath);
    const record = readRecord(root, relativePath, diagnostics);
    if (record.data.record_type !== 'identity-retirement') {
      continue;
    }
    const retiredIdentity = stringValue(record.data.retired_identity);
    const survivor = stringValue(record.data.survivor);
    if (
      !isKnowledgeIdentity(retiredIdentity) ||
      !isKnowledgeIdentity(survivor) ||
      identityType(retiredIdentity) !== identityType(survivor) ||
      !stringValue(record.data.reason) ||
      !stringValue(record.data.decided_by) ||
      !dateValue(record.data.decided_on)
    ) {
      diagnostics.push(
        `${relativePath}: identity retirement requires same-type Knowledge identities, reason, Curator, and decision date`,
      );
      continue;
    }
    if (retiredIdentity === survivor) {
      diagnostics.push(
        `${relativePath}: identity retirement survivor must differ from retired_identity`,
      );
      continue;
    }
    if (retirements.has(retiredIdentity)) {
      diagnostics.push(
        `${relativePath}: multiple retirement records reserve ${retiredIdentity}`,
      );
      continue;
    }
    retirements.set(retiredIdentity, { retiredIdentity, survivor });
  }
  return retirements;
}

function validateRecipe(source: SourceRecord, diagnostics: string[]): void {
  for (const key of Object.keys(source.data)) {
    if (!RECIPE_FRONTMATTER.has(key)) {
      diagnostics.push(
        `${source.relativePath}: recipe frontmatter field ${key} is not allowed`,
      );
    }
  }
  const tags = stringArray(source.data.tags);
  const dishTags = tags.filter((tag) => DISH_TAGS.has(tag));
  if (dishTags.length !== 1) {
    diagnostics.push(
      `${source.relativePath}: recipe requires exactly one approved dish-* tag`,
    );
  }
  const basis = source.data.scale_basis;
  if (
    !isRecord(basis) ||
    !isIdentityOfType(basis.ingredient, 'ingredient') ||
    !positiveNumber(basis.quantity_g)
  ) {
    diagnostics.push(
      `${source.relativePath}: scale_basis requires ingredient identity and positive quantity_g`,
    );
  }
  if (/^#\s+/mu.test(source.body)) {
    diagnostics.push(
      `${source.relativePath}: recipe body must not contain an H1`,
    );
  }
  if (/^##\s+(STRUCTURAL NOTES|Structural Notes)/mu.test(source.body)) {
    diagnostics.push(
      `${source.relativePath}: Structural Notes are not part of the recipe contract`,
    );
  }
  validatePhases(source, basis, diagnostics);
}

function isUnpublishedRecipe(relativePath: string): boolean {
  return (
    relativePath.startsWith(`recipes${path.sep}drafts${path.sep}`) ||
    relativePath.startsWith(`recipes${path.sep}superseded${path.sep}`)
  );
}

function validateKnowledge(
  source: SourceRecord,
  entry: LibraryEntry,
  curations: Map<string, SourceRecord>,
  diagnostics: string[],
): void {
  if (!curations.has(entry.identity)) {
    diagnostics.push(
      `${source.relativePath}: Knowledge Note lacks an establish-subject Curation record`,
    );
  }
  const requiredSections: Record<KnowledgeType, string[]> = {
    ingredient: ['## Functional Profile', '## Handling', '## Culinary Use'],
    principle: [
      '## Core Mechanism',
      '## Conditions and Controls',
      '## Culinary Implications',
    ],
    technique: ['## Purpose', '## Controls', '## Process', '## Failure Modes'],
  };
  for (const heading of requiredSections[entry.type as KnowledgeType]) {
    if (!source.body.includes(heading)) {
      diagnostics.push(
        `${source.relativePath}: Knowledge Note requires ${heading}`,
      );
    }
  }
}

function validateExperiment(source: SourceRecord, diagnostics: string[]): void {
  for (const key of Object.keys(source.data)) {
    if (!EXPERIMENT_FRONTMATTER.has(key)) {
      diagnostics.push(
        `${source.relativePath}: experiment frontmatter field ${key} is not allowed`,
      );
    }
  }
  if (!isExperimentSubject(source.data.primary_subject)) {
    diagnostics.push(
      `${source.relativePath}: Experiment requires exactly one valid primary_subject`,
    );
  }
  if (source.data.status !== 'draft' && source.data.status !== 'completed') {
    diagnostics.push(
      `${source.relativePath}: Experiment status must be draft or completed`,
    );
    return;
  }
  if (
    source.data.corrects !== undefined &&
    source.data.corrects !== null &&
    !isIdentityOfType(source.data.corrects, 'experiment')
  ) {
    diagnostics.push(
      `${source.relativePath}: corrects must be a bare Experiment identity or null`,
    );
  }
  if (source.data.status !== 'completed') {
    return;
  }
  for (const section of ['Hypothesis', 'Procedure', 'Results', 'Decision']) {
    if (!sectionBody(source.body, section)) {
      diagnostics.push(
        `${source.relativePath}: Completed Experiment requires ## ${section}`,
      );
    }
  }
}

function validateExperiments(
  sources: SourceRecord[],
  entries: Map<string, LibraryEntry[]>,
  recipeVersions: Map<string, LibraryEntry>,
  retirements: Map<string, IdentityRetirement>,
  diagnostics: string[],
): void {
  for (const source of sources.filter((candidate) =>
    candidate.relativePath.startsWith(`experiments${path.sep}`),
  )) {
    const subject = source.data.primary_subject;
    if (!isExperimentSubject(subject)) {
      continue;
    }
    if (subject.type === 'recipe-version') {
      if (!recipeVersions.has(`${subject.recipe}@${subject.version}`)) {
        diagnostics.push(
          `${source.relativePath}: primary_subject recipe version ${subject.recipe}@${subject.version} does not resolve`,
        );
      }
    } else if (subject.type === 'ingredient-use') {
      const recipe = recipeVersions.get(`${subject.recipe}@${subject.version}`);
      if (!recipe) {
        diagnostics.push(
          `${source.relativePath}: primary_subject recipe version ${subject.recipe}@${subject.version} does not resolve`,
        );
      } else if (!hasIngredientUse(recipe.body, subject.phase, subject.key)) {
        diagnostics.push(
          `${source.relativePath}: primary_subject Ingredient Use ${subject.phase}/${subject.key} does not resolve in ${subject.recipe}@${subject.version}`,
        );
      }
    } else {
      const retirement = retirements.get(subject.identity);
      if (retirement) {
        if (!isPreservedRetiredExperiment(source, subject.identity)) {
          diagnostics.push(
            `${source.relativePath}: retired identity ${subject.identity} is only valid for a preserved Completed Experiment subject`,
          );
        }
      } else if (
        !entries
          .get(subject.identity)
          ?.some((entry) => entry.type === subject.type)
      ) {
        diagnostics.push(
          `${source.relativePath}: primary_subject ${subject.identity} does not resolve as a ${subject.type}`,
        );
      }
    }
    const corrects = stringValue(source.data.corrects);
    if (corrects) {
      const corrected = entries
        .get(corrects)
        ?.find((entry) => entry.type === 'experiment');
      const correctedSource = sources.find(
        (candidate) => stringValue(candidate.data.identity) === corrects,
      );
      if (
        corrected?.type !== 'experiment' ||
        correctedSource?.data.status !== 'completed'
      ) {
        diagnostics.push(
          `${source.relativePath}: corrects must resolve to a Completed Experiment`,
        );
      } else if (corrected.identity === stringValue(source.data.identity)) {
        diagnostics.push(
          `${source.relativePath}: an Experiment cannot correct itself`,
        );
      }
    }
  }
}

function validatePriorCompletedEvidence(
  sources: SourceRecord[],
  diagnostics: string[],
): void {
  const previousRoot = process.env.CULINARY_LIBRARY_PREVIOUS_ROOT;
  if (!previousRoot) {
    return;
  }
  const previousDirectory = path.join(previousRoot, 'experiments');
  if (!fs.existsSync(previousDirectory)) {
    return;
  }
  const previous = new Map<string, string>();
  for (const filePath of readMarkdownFiles(previousDirectory)) {
    const source = readRecord(
      previousRoot,
      path.relative(previousRoot, filePath),
      diagnostics,
    );
    const identity = stringValue(source.data.identity);
    if (identity && source.data.status === 'completed') {
      previous.set(identity, completedEvidenceFingerprint(source));
    }
  }
  const current = new Map(
    sources
      .filter((candidate) =>
        candidate.relativePath.startsWith(`experiments${path.sep}`),
      )
      .flatMap((source) => {
        const identity = stringValue(source.data.identity);
        return identity ? [[identity, source] as const] : [];
      }),
  );
  for (const [identity, fingerprint] of previous) {
    const source = current.get(identity);
    if (!source) {
      diagnostics.push(
        `experiments: prior completed evidence for ${identity} is missing`,
      );
    } else if (
      source.data.status !== 'completed' ||
      fingerprint !== completedEvidenceFingerprint(source)
    ) {
      diagnostics.push(
        `${source.relativePath}: prior completed evidence for ${identity} is immutable`,
      );
    }
  }
}

function completedEvidenceFingerprint(source: SourceRecord): string {
  return stableJson({
    decision: sectionBody(source.body, 'Decision'),
    hypothesis: sectionBody(source.body, 'Hypothesis'),
    primary_subject: source.data.primary_subject,
    procedure: sectionBody(source.body, 'Procedure'),
    results: sectionBody(source.body, 'Results'),
  });
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(stableJson).join(',')}]`;
  }
  if (isRecord(value)) {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableJson(value[key])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

function sectionBody(body: string, heading: string): string | undefined {
  const match = body.match(
    new RegExp(
      `^## ${heading}\\s*\\n\\s*\\n([\\s\\S]*?)(?=^## |(?![\\s\\S]))`,
      'mu',
    ),
  );
  return match?.[1]?.trim() || undefined;
}

type ExperimentSubject =
  | { type: 'recipe-version'; recipe: string; version: number }
  | {
      type: 'ingredient-use';
      recipe: string;
      version: number;
      phase: string;
      key: string;
    }
  | { type: 'technique' | 'principle'; identity: string };

function isExperimentSubject(value: unknown): value is ExperimentSubject {
  if (!isRecord(value) || typeof value.type !== 'string') {
    return false;
  }
  if (value.type === 'recipe-version') {
    return (
      hasExactlyKeys(value, ['type', 'recipe', 'version']) &&
      isIdentityOfType(value.recipe, 'recipe') &&
      positiveInteger(value.version) !== undefined
    );
  }
  if (value.type === 'ingredient-use') {
    return (
      hasExactlyKeys(value, ['type', 'recipe', 'version', 'phase', 'key']) &&
      isIdentityOfType(value.recipe, 'recipe') &&
      positiveInteger(value.version) !== undefined &&
      typeof value.phase === 'string' &&
      /^PHASE [A-Z]+ — .+/u.test(value.phase) &&
      typeof value.key === 'string' &&
      /^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(value.key)
    );
  }
  return (
    hasExactlyKeys(value, ['type', 'identity']) &&
    (value.type === 'technique' || value.type === 'principle') &&
    isIdentityOfType(value.identity, value.type)
  );
}

function hasExactlyKeys(
  value: Record<string, unknown>,
  keys: string[],
): boolean {
  const actual = Object.keys(value).sort();
  return (
    actual.length === keys.length &&
    actual.every((key, index) => key === keys.slice().sort()[index])
  );
}

function primarySubjectLabel(value: unknown): string | undefined {
  if (!isExperimentSubject(value)) {
    return undefined;
  }
  if (value.type === 'recipe-version') {
    return `${value.recipe} v${value.version}`;
  }
  if (value.type === 'ingredient-use') {
    return `${value.recipe} v${value.version}; ${value.phase}; Ingredient Use ${value.key}`;
  }
  return value.identity;
}

function hasIngredientUse(
  body: string,
  phaseName: string,
  key: string,
): boolean {
  const phase =
    body.match(
      new RegExp(
        `^## ${escapeRegExp(phaseName)}\\s*\\n([\\s\\S]*?)(?=^## |(?![\\s\\S]))`,
        'mu',
      ),
    )?.[1] ?? '';
  return tableAfter(phase, 'Ingredient Uses').some(
    (row) => row.Key?.trim() === key,
  );
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
}
function validatePhases(
  source: SourceRecord,
  basis: unknown,
  diagnostics: string[],
): void {
  const phaseStarts = [...source.body.matchAll(/^## (PHASE [A-Z]+ — .+)$/gmu)];
  if (phaseStarts.length === 0) {
    diagnostics.push(
      `${source.relativePath}: recipe requires semantic PHASE headings`,
    );
    return;
  }
  const phaseNames = new Set<string>();
  const producedOutputs = new Map<
    string,
    { consumers: number; phase: string }
  >();
  let basisTotal = 0;
  for (let index = 0; index < phaseStarts.length; index += 1) {
    const match = phaseStarts[index];
    const phaseName = match?.[1] ?? '';
    if (phaseNames.has(phaseName)) {
      diagnostics.push(`${source.relativePath}: duplicate phase ${phaseName}`);
    }
    phaseNames.add(phaseName);
    const start = (match?.index ?? 0) + (match?.[0].length ?? 0);
    const end =
      phaseStarts[index + 1]?.index ??
      source.body.search(/^## FAILURE MODES$/mu);
    const phase = source.body.slice(start, end < 0 ? source.body.length : end);
    const headings = [...phase.matchAll(/^### (.+)$/gmu)].map(
      (heading) => heading[1] ?? '',
    );
    const knownOrder = [
      'Ingredient Uses',
      'Technique Applications',
      'Principles',
      'Method',
      'Phase Outputs Used',
      'Phase Outputs',
    ];
    let last = -1;
    for (const heading of headings) {
      const position = knownOrder.indexOf(heading);
      if (position < 0) {
        diagnostics.push(
          `${source.relativePath}: ${phaseName} has unsupported subsection ${heading}`,
        );
      } else if (position < last) {
        diagnostics.push(
          `${source.relativePath}: ${phaseName} subsections are out of semantic order`,
        );
      } else {
        last = position;
      }
    }
    if (
      !headings.includes('Method') ||
      !/^### Method\s*\n\s*\n1\. /mu.test(phase)
    ) {
      diagnostics.push(
        `${source.relativePath}: ${phaseName} requires an ordered imperative Method`,
      );
    }
    const uses = tableAfter(phase, 'Ingredient Uses');
    const phaseIngredientReferences = new Set<string>();
    for (const row of uses) {
      const ingredient = referenceIdentity(row.Ingredient);
      const quantity = row.Quantity?.trim();
      if (!ingredient || !quantity) {
        diagnostics.push(
          `${source.relativePath}: ${phaseName} Ingredient Use needs ingredient and quantity`,
        );
        continue;
      }
      if (!ingredient.startsWith('ingredient/')) {
        diagnostics.push(
          `${source.relativePath}: ${phaseName} Ingredient Uses requires an ingredient target, not ${ingredient}`,
        );
      }
      if (phaseIngredientReferences.has(ingredient)) {
        diagnostics.push(
          `${source.relativePath}: ${phaseName} repeats Ingredient Use ${ingredient}`,
        );
      }
      phaseIngredientReferences.add(ingredient);
      const numeric = quantity.match(/^(\d+(?:\.\d+)?) (g|ml)$/u);
      if (!numeric && quantity !== 'As needed') {
        diagnostics.push(
          `${source.relativePath}: ${phaseName} quantity ${quantity} must use g, ml, or As needed`,
        );
      }
      const scale = row.Scaling?.trim();
      if (numeric && isRecord(basis) && positiveNumber(basis.quantity_g)) {
        const expected = scalingFor(
          numeric[1] ?? '0',
          String(basis.quantity_g),
        );
        if (scale !== expected) {
          diagnostics.push(
            `${source.relativePath}: ${phaseName} scaling ${scale ?? ''} must be ${expected}`,
          );
        }
        if (ingredient === basis.ingredient && numeric[2] === 'g') {
          basisTotal += Number(numeric[1]);
        }
      } else if (quantity === 'As needed' && scale !== '—') {
        diagnostics.push(
          `${source.relativePath}: ${phaseName} As needed quantity must use — scaling`,
        );
      }
    }
    for (const reference of referencesIn(
      sectionAfter(phase, 'Technique Applications'),
    )) {
      if (!reference.identity.startsWith('technique/')) {
        diagnostics.push(
          `${source.relativePath}: ${phaseName} Technique Applications requires a technique target, not ${reference.identity}`,
        );
      }
    }
    for (const reference of referencesIn(sectionAfter(phase, 'Principles'))) {
      if (!reference.identity.startsWith('principle/')) {
        diagnostics.push(
          `${source.relativePath}: ${phaseName} Principles requires a principle target, not ${reference.identity}`,
        );
      }
    }
    for (const output of tableAfter(phase, 'Phase Outputs')) {
      const key = output.Key?.trim();
      if (!key || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(key)) {
        diagnostics.push(
          `${source.relativePath}: ${phaseName} Phase Output requires a lowercase local key`,
        );
      } else if (producedOutputs.has(key)) {
        diagnostics.push(
          `${source.relativePath}: ${phaseName} duplicates Phase Output ${key}`,
        );
      } else {
        producedOutputs.set(key, { consumers: 0, phase: phaseName });
      }
    }
    for (const outputUse of tableAfter(phase, 'Phase Outputs Used')) {
      const key = outputUse.Use?.match(/`([a-z0-9]+(?:-[a-z0-9]+)*)`/u)?.[1];
      const producer = key ? producedOutputs.get(key) : undefined;
      if (!key || !producer) {
        diagnostics.push(
          `${source.relativePath}: ${phaseName} Phase Outputs Used must name an earlier local key`,
        );
      } else {
        producer.consumers += 1;
      }
    }
  }
  if (
    !/^## FAILURE MODES\s*\n\s*\n\| Symptom \| Likely cause \| Corrective action \|/mu.test(
      source.body,
    )
  ) {
    diagnostics.push(
      `${source.relativePath}: recipe requires a Failure Modes table`,
    );
  }
  if (
    isRecord(basis) &&
    positiveNumber(basis.quantity_g) &&
    basisTotal !== Number(basis.quantity_g)
  ) {
    diagnostics.push(
      `${source.relativePath}: scale basis Ingredient Uses total ${basisTotal} g, not ${basis.quantity_g} g`,
    );
  }
  for (const [key, output] of producedOutputs) {
    if (output.consumers === 0) {
      diagnostics.push(
        `${source.relativePath}: Phase Output ${key} from ${output.phase} has no later consumer`,
      );
    }
  }
}

function validateInventorySources(
  inventories: InventoryRow[],
  diagnostics: string[],
): void {
  const seen = new Set<string>();
  for (const inventory of inventories) {
    const exactVersion = `${inventory.identity}@${inventory.version}`;
    if (seen.has(exactVersion)) {
      diagnostics.push(
        `records/migrations: multiple inventory rows admit ${exactVersion}`,
      );
    }
    seen.add(exactVersion);
  }
}

function validateReferences(
  entriesByIdentity: Map<string, LibraryEntry[]>,
  recipeVersions: Map<string, LibraryEntry>,
  retirements: Map<string, IdentityRetirement>,
  diagnostics: string[],
): void {
  for (const entries of entriesByIdentity.values()) {
    for (const entry of entries) {
      for (const reference of entry.references) {
        if (retirements.has(reference.identity)) {
          diagnostics.push(
            `${entry.sourcePath}:${reference.line}: retired identity ${reference.identity} cannot be used by a current reference`,
          );
          continue;
        }
        const targets = entriesByIdentity.get(reference.identity) ?? [];
        if (targets.length === 0) {
          diagnostics.push(
            `${entry.sourcePath}:${reference.line}: missing reference ${reference.identity}`,
          );
        } else if (
          reference.version !== undefined &&
          !reference.identity.startsWith('recipe/')
        ) {
          diagnostics.push(
            `${entry.sourcePath}:${reference.line}: exact version reference ${reference.identity}@${reference.version} must target a Recipe`,
          );
        } else if (
          reference.version !== undefined &&
          !recipeVersions.has(`${reference.identity}@${reference.version}`)
        ) {
          diagnostics.push(
            `${entry.sourcePath}:${reference.line}: missing Recipe Version ${reference.identity}@${reference.version}`,
          );
        }
      }
    }
  }
}

function validateRetiredStructuredReferences(
  sources: SourceRecord[],
  retirements: Map<string, IdentityRetirement>,
  diagnostics: string[],
): void {
  for (const source of sources) {
    if (!source.relativePath.startsWith(`recipes${path.sep}`)) {
      continue;
    }
    const basis = source.data.scale_basis;
    if (isRecord(basis) && retirements.has(String(basis.ingredient))) {
      diagnostics.push(
        `${source.relativePath}: retired identity ${basis.ingredient} cannot be used as scale_basis ingredient`,
      );
    }
  }
}

function validateRetirements(
  retirements: Map<string, IdentityRetirement>,
  entries: Map<string, LibraryEntry[]>,
  eligible: LibraryEntry[],
  diagnostics: string[],
): void {
  const eligibleIdentities = new Set(eligible.map((entry) => entry.identity));
  const previousRoot = process.env.CULINARY_LIBRARY_PREVIOUS_ROOT;
  const previousIdentities =
    previousRoot && fs.existsSync(previousRoot)
      ? new Set(
          readSourceRecords(previousRoot, []).flatMap((source) => {
            const identity = stringValue(source.data.identity);
            return identity ? [identity] : [];
          }),
        )
      : undefined;

  for (const retirement of retirements.values()) {
    if (retirements.has(retirement.survivor)) {
      diagnostics.push(
        `records/curation: retirement ${retirement.retiredIdentity} cannot redirect through retired survivor ${retirement.survivor}`,
      );
    }
    if (entries.has(retirement.retiredIdentity)) {
      diagnostics.push(
        `records/curation: retired identity ${retirement.retiredIdentity} must not be present in current content`,
      );
    }
    if (!eligibleIdentities.has(retirement.survivor)) {
      diagnostics.push(
        `records/curation: retirement survivor ${retirement.survivor} does not resolve to an eligible Knowledge Note`,
      );
    }
    if (!previousIdentities?.has(retirement.retiredIdentity)) {
      diagnostics.push(
        `records/curation: retirement ${retirement.retiredIdentity} must preserve an established identity from the prior revision`,
      );
    }
  }
}

function validatePublisherRoutes(
  routes: PublisherRoute[],
  canonicalRecipes: Map<string, LibraryEntry>,
  recipeVersions: Map<string, LibraryEntry>,
  inventories: InventoryRow[],
  eligible: LibraryEntry[],
  diagnostics: string[],
): void {
  const sources = new Set<string>();
  const canonicalRoutes = new Set(
    [...canonicalRecipes.keys()].map((identity) => routeFor(identity)),
  );
  const eligibleRecipes = new Set(
    eligible
      .filter((entry) => entry.type === 'recipe')
      .map((entry) => entry.identity),
  );

  for (const route of routes) {
    if (sources.has(route.source)) {
      diagnostics.push(`publisher route ${route.source} is not unique`);
    }
    sources.add(route.source);
    if (canonicalRoutes.has(route.source)) {
      diagnostics.push(
        `publisher route ${route.source} collides with canonical route`,
      );
    }
    if (route.type === 'redirect') {
      if (!eligibleRecipes.has(route.destination)) {
        diagnostics.push(
          `publisher redirect destination ${route.destination} does not resolve to an eligible Canonical Recipe`,
        );
      }
      continue;
    }
    if (canonicalRecipes.has(route.recipe)) {
      diagnostics.push(
        `publisher withdrawal recipe ${route.recipe} remains a Canonical Recipe`,
      );
    }
    const preserved = [...recipeVersions.values()].some(
      (version) =>
        version.identity === route.recipe &&
        version.sourcePath.startsWith(
          `recipes${path.sep}superseded${path.sep}`,
        ),
    );
    const preservedMigrationDraft = inventories.some((inventory) => {
      const draft = recipeVersions.get(`${route.recipe}@${inventory.version}`);
      return (
        inventory.approved &&
        inventory.identity === route.recipe &&
        inventory.disposition === 'move-to-draft' &&
        draft?.sourcePath.startsWith(`recipes${path.sep}drafts${path.sep}`)
      );
    });
    if (!preserved && !preservedMigrationDraft) {
      diagnostics.push(
        `publisher withdrawal recipe ${route.recipe} has no preserved Superseded Recipe Version or exact approved move-to-draft version`,
      );
    }
  }
}

function isPreservedRetiredExperiment(
  source: SourceRecord,
  retiredIdentity: string,
): boolean {
  if (source.data.status !== 'completed') {
    return false;
  }
  const previousRoot = process.env.CULINARY_LIBRARY_PREVIOUS_ROOT;
  if (!previousRoot || !fs.existsSync(previousRoot)) {
    return false;
  }
  const previousPath = path.join(previousRoot, source.relativePath);
  if (!fs.existsSync(previousPath)) {
    return false;
  }
  const previous = readRecord(previousRoot, source.relativePath, []);
  const previousSubject = previous.data.primary_subject;
  return (
    previous.data.status === 'completed' &&
    isExperimentSubject(previousSubject) &&
    (previousSubject.type === 'technique' ||
      previousSubject.type === 'principle') &&
    previousSubject.identity === retiredIdentity &&
    stableJson(previousSubject) === stableJson(source.data.primary_subject)
  );
}

function recipeVersionIdentity(entry: LibraryEntry): string | undefined {
  return entry.version === undefined
    ? undefined
    : `${entry.identity}@${entry.version}`;
}
function isApprovedRecipe(
  entry: LibraryEntry,
  inventories: InventoryRow[],
): boolean {
  return inventories.some(
    (row) =>
      row.identity === entry.identity &&
      row.version === entry.version &&
      row.disposition === 'retain-canonical',
  );
}

function isPromotedRecipe(
  entry: LibraryEntry,
  promotions: PromotionRecord[],
): boolean {
  return promotions.some(
    (promotion) =>
      promotion.recipe === entry.identity &&
      promotion.version === entry.version,
  );
}

function validatePromotions(
  promotions: PromotionRecord[],
  sources: SourceRecord[],
  canonicalRecipes: Map<string, LibraryEntry>,
  recipeVersions: Map<string, LibraryEntry>,
  inventories: InventoryRow[],
  diagnostics: string[],
): void {
  const byExactVersion = new Map<string, PromotionRecord>();
  const experiments = new Map(
    sources
      .filter((source) =>
        source.relativePath.startsWith(`experiments${path.sep}`),
      )
      .flatMap((source) => {
        const identity = stringValue(source.data.identity);
        return identity ? [[identity, source] as const] : [];
      }),
  );

  for (const promotion of promotions) {
    if (!promotion.recipe || promotion.version === undefined) {
      continue;
    }
    const exactVersion = `${promotion.recipe}@${promotion.version}`;
    if (byExactVersion.has(exactVersion)) {
      diagnostics.push(
        `${promotion.filePath}: multiple Promotion Records admit ${exactVersion}`,
      );
      continue;
    }
    byExactVersion.set(exactVersion, promotion);
    const canonical = canonicalRecipes.get(promotion.recipe);
    if (!canonical || canonical.version !== promotion.version) {
      diagnostics.push(
        `${promotion.filePath}: Promotion must admit the current Canonical Recipe ${exactVersion}`,
      );
    }
    const seenExperiments = new Set<string>();
    for (const identity of promotion.supportingExperiments) {
      if (seenExperiments.has(identity)) {
        diagnostics.push(
          `${promotion.filePath}: supporting_experiments repeats ${identity}`,
        );
        continue;
      }
      seenExperiments.add(identity);
      const experiment = experiments.get(identity);
      const subject = experiment?.data.primary_subject;
      if (
        experiment?.data.status !== 'completed' ||
        !isExperimentSubject(subject) ||
        subject.type !== 'recipe-version' ||
        subject.recipe !== promotion.recipe ||
        subject.version !== promotion.version
      ) {
        diagnostics.push(
          `${promotion.filePath}: supporting Experiment ${identity} must be Completed evidence for exact whole Recipe Version ${exactVersion}`,
        );
      }
    }
  }

  for (const canonical of canonicalRecipes.values()) {
    if (
      !isApprovedRecipe(canonical, inventories) &&
      !byExactVersion.has(`${canonical.identity}@${canonical.version}`)
    ) {
      diagnostics.push(
        `${canonical.sourcePath}: Canonical Recipe requires an exact Promotion Record or approved grandfathering row`,
      );
    }
  }

  validatePromotionHistory(
    promotions,
    sources,
    canonicalRecipes,
    recipeVersions,
    inventories,
    diagnostics,
  );
}

function validatePromotionHistory(
  promotions: PromotionRecord[],
  sources: SourceRecord[],
  canonicalRecipes: Map<string, LibraryEntry>,
  recipeVersions: Map<string, LibraryEntry>,
  inventories: InventoryRow[],
  diagnostics: string[],
): void {
  const previousRoot = process.env.CULINARY_LIBRARY_PREVIOUS_ROOT;
  if (!previousRoot || !fs.existsSync(previousRoot)) {
    if (promotions.length > 0) {
      diagnostics.push(
        'records/promotions: prior revision is required to validate Promotion history',
      );
    }
    return;
  }
  const previousDiagnostics: string[] = [];
  const previousSources = readSourceRecords(previousRoot, previousDiagnostics);
  if (previousDiagnostics.length > 0) {
    diagnostics.push(
      ...previousDiagnostics.map(
        (diagnostic) => `previous revision: ${diagnostic}`,
      ),
    );
    return;
  }
  const previousCanonical = new Map<string, SourceRecord>(
    previousSources
      .filter(
        (source) =>
          source.relativePath.startsWith(`recipes${path.sep}`) &&
          !isUnpublishedRecipe(source.relativePath),
      )
      .flatMap((source) => {
        const identity = stringValue(source.data.identity);
        const version = positiveInteger(source.data.version);
        return identity && version
          ? [[`${identity}@${version}`, source] as const]
          : [];
      }),
  );
  const previousDrafts = new Set(
    previousSources
      .filter((source) =>
        source.relativePath.startsWith(`recipes${path.sep}drafts${path.sep}`),
      )
      .flatMap((source) => {
        const identity = stringValue(source.data.identity);
        const version = positiveInteger(source.data.version);
        return identity && version ? [`${identity}@${version}`] : [];
      }),
  );

  for (const canonical of canonicalRecipes.values()) {
    const exactVersion = `${canonical.identity}@${canonical.version}`;
    const isPromoted = promotions.some(
      (promotion) =>
        promotion.recipe === canonical.identity &&
        promotion.version === canonical.version,
    );
    const predecessor = [...previousCanonical.entries()].find(
      ([exactVersion]) => exactVersion.startsWith(`${canonical.identity}@`),
    );
    if (!predecessor) {
      if (isPromoted && !previousDrafts.has(exactVersion)) {
        diagnostics.push(
          `${canonical.sourcePath}: promoted Recipe Version ${exactVersion} was not a prior Recipe Draft`,
        );
      }
      continue;
    }
    const [previousExactVersion, previousSource] = predecessor;
    if (previousExactVersion === `${canonical.identity}@${canonical.version}`) {
      continue;
    }
    if (!previousDrafts.has(`${canonical.identity}@${canonical.version}`)) {
      diagnostics.push(
        `${canonical.sourcePath}: promoted Recipe Version ${canonical.identity}@${canonical.version} was not a prior Recipe Draft`,
      );
    }
    const historical = recipeVersions.get(previousExactVersion);
    if (
      !historical ||
      !historical.sourcePath.startsWith(
        `recipes${path.sep}superseded${path.sep}`,
      )
    ) {
      diagnostics.push(
        `${canonical.sourcePath}: Promotion must preserve predecessor ${previousExactVersion} as a Superseded Recipe Version`,
      );
    } else {
      const currentSource = sources.find(
        (source) => source.relativePath === historical.sourcePath,
      );
      if (
        !currentSource ||
        recipeFingerprint(currentSource) !== recipeFingerprint(previousSource)
      ) {
        diagnostics.push(
          `${historical.sourcePath}: Superseded Recipe Version ${previousExactVersion} is immutable`,
        );
      }
    }
  }

  for (const inventory of inventories) {
    const exactVersion = `${inventory.identity}@${inventory.version}`;
    const legacySourceExists = previousSources.some(
      (source) =>
        source.relativePath === inventory.source &&
        !stringValue(source.data.identity),
    );
    if (
      inventory.disposition === 'retain-canonical' &&
      canonicalRecipes.get(inventory.identity)?.version === inventory.version &&
      !previousCanonical.has(exactVersion) &&
      !legacySourceExists
    ) {
      diagnostics.push(
        `records/migrations: grandfathering exemption ${exactVersion} was not an existing Canonical Recipe in the prior revision`,
      );
    }
  }

  for (const experiment of previousSources) {
    if (
      !experiment.relativePath.startsWith(`experiments${path.sep}`) ||
      experiment.data.status !== 'completed' ||
      !isExperimentSubject(experiment.data.primary_subject)
    ) {
      continue;
    }
    const subject = experiment.data.primary_subject;
    if (
      subject.type !== 'recipe-version' &&
      subject.type !== 'ingredient-use'
    ) {
      continue;
    }
    const exactVersion = `${subject.recipe}@${subject.version}`;
    const priorRecipe = previousSources.find(
      (source) => recipeVersionIdentityFromSource(source) === exactVersion,
    );
    const currentRecipe = recipeVersions.get(exactVersion);
    const targetsDraft = priorRecipe?.relativePath.startsWith(
      `recipes${path.sep}drafts${path.sep}`,
    );
    if (
      (subject.type === 'ingredient-use' || targetsDraft) &&
      priorRecipe &&
      currentRecipe
    ) {
      const currentSource = sources.find(
        (source) => source.relativePath === currentRecipe.sourcePath,
      );
      if (
        currentSource &&
        recipeFingerprint(currentSource) !== recipeFingerprint(priorRecipe)
      ) {
        diagnostics.push(
          `${currentSource.relativePath}: Recipe Draft ${exactVersion} changed after completed evidence; Culinary Changes require a new Recipe Draft version`,
        );
      }
    }
  }
}

function recipeVersionIdentityFromSource(
  source: SourceRecord,
): string | undefined {
  if (!source.relativePath.startsWith(`recipes${path.sep}`)) {
    return undefined;
  }
  const identity = stringValue(source.data.identity);
  const version = frontmatterScalar(source.filePath, 'version');
  return identity && version && /^[1-9]\d*$/u.test(version)
    ? `${identity}@${version}`
    : undefined;
}

function recipeFingerprint(source: SourceRecord): string {
  return stableJson({ body: source.body, data: source.data });
}

function referencesIn(body: string, startLine = 1): ContentReference[] {
  return [...body.matchAll(REF_PATTERN)].map((match) => ({
    identity: match[2] ?? '',
    line: startLine + body.slice(0, match.index).split(/\r?\n/u).length - 1,
    version: match[3] ? Number(match[3]) : undefined,
  }));
}

/** Search the declared uses and applications in each Phase of a validated Recipe. */
export function recipePhaseSearchNames(
  body: string,
  titlesByIdentity: ReadonlyMap<string, string>,
): string[] {
  const names = new Set<string>();
  for (const section of body.split(/^## /mu)) {
    if (!/^PHASE [A-Z]+ — /u.test(section)) continue;
    const cells = [
      ...tableAfter(section, 'Ingredient Uses').map((row) => row.Ingredient),
      ...tableAfter(section, 'Technique Applications').map(
        (row) => row.Technique,
      ),
    ];
    for (const cell of cells) {
      for (const [, label, identity] of (cell ?? '').matchAll(REF_PATTERN)) {
        names.add(label);
        const title = titlesByIdentity.get(identity);
        if (title) names.add(title);
      }
    }
  }
  return [...names];
}

function tableAfter(
  markdown: string,
  heading: string,
): Record<string, string>[] {
  const match = markdown.match(
    new RegExp(`^### ${heading}\\s*\\n\\s*\\n((?:\\|.*\\n?)+)`, 'mu'),
  );
  return match ? parseTable(match[1] ?? '') : [];
}

function sectionAfter(markdown: string, heading: string): string {
  const match = markdown.match(
    new RegExp(`^### ${heading}\\s*\\n([\\s\\S]*?)(?=^### |$)`, 'mu'),
  );
  return match?.[1] ?? '';
}

function parseTable(markdown: string): Record<string, string>[] {
  const lines = markdown
    .split(/\r?\n/u)
    .filter((line) => line.trim().startsWith('|'));
  if (lines.length < 2) {
    return [];
  }
  const headers = splitTableLine(lines[0] ?? '');
  return lines.slice(2).map((line) => {
    const values = splitTableLine(line);
    return Object.fromEntries(
      headers.map((header, index) => [header, values[index] ?? '']),
    );
  });
}

function splitTableLine(line: string): string[] {
  return line
    .trim()
    .replace(/^\||\|$/gu, '')
    .split('|')
    .map((value) => value.trim());
}

function referenceIdentity(value: string | undefined): string | undefined {
  return value?.match(/\]\(ref:([^@)]+)(?:@\d+)?\)/u)?.[1];
}

function scalingFor(quantity: string, basis: string): string {
  const numerator = decimalToInteger(quantity);
  const denominator = decimalToInteger(basis);
  const quantityScale = 10n ** BigInt(decimalPlaces(quantity));
  const basisScale = 10n ** BigInt(decimalPlaces(basis));
  const scaledNumerator = numerator * basisScale * 10_000n;
  const scaledDenominator = denominator * quantityScale;
  const hundredths =
    (scaledNumerator + scaledDenominator / 2n) / scaledDenominator;
  return `${(hundredths / 100n).toString()}.${(hundredths % 100n).toString().padStart(2, '0')}%`;
}

function decimalToInteger(value: string): bigint {
  return BigInt(value.replace('.', ''));
}

function decimalPlaces(value: string): number {
  return value.split('.')[1]?.length ?? 0;
}

function readMarkdownFiles(directory: string): string[] {
  const files = fs
    .readdirSync(directory, { withFileTypes: true })
    .flatMap((entry) => {
      const filePath = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        return readMarkdownFiles(filePath);
      }
      return entry.isFile() && entry.name.endsWith('.md') ? [filePath] : [];
    });
  return files.sort();
}

function stringValue(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function dateValue(value: unknown): string | undefined {
  const candidate =
    value instanceof Date
      ? value.toISOString().slice(0, 10)
      : stringValue(value);
  if (!candidate || !/^\d{4}-\d{2}-\d{2}$/u.test(candidate)) {
    return undefined;
  }
  const date = new Date(`${candidate}T00:00:00.000Z`);
  return !Number.isNaN(date.valueOf()) &&
    date.toISOString().slice(0, 10) === candidate
    ? candidate
    : undefined;
}

function candidateMatchesLabel(candidate: string, label: string): boolean {
  const match =
    /^candidate\/(technique|principle|ingredient)-[a-z0-9]+(?:-[a-z0-9]+)*$/u.exec(
      candidate,
    );
  const key = label
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, '-')
    .replace(/^-|-$/gu, '');
  return Boolean(match && candidate === `candidate/${match[1]}-${key}`);
}

type CurationEvidenceSource = {
  isLegacyMapping: boolean;
  observations: Set<string>;
};

function curationEvidenceSources(
  root: string,
  sourceRecords: SourceRecord[],
  inventories: InventoryRow[],
  diagnostics: string[],
): Map<string, CurationEvidenceSource> {
  const sources = new Map<string, CurationEvidenceSource>();
  const legacySources = new Map(
    sourceRecords
      .filter(
        (source) =>
          source.relativePath.startsWith(`recipes${path.sep}`) &&
          !stringValue(source.data.identity),
      )
      .map((source) => [source.relativePath, source] as const),
  );

  for (const source of sourceRecords) {
    const recipeVersion = recipeVersionIdentityFromSource(source);
    if (recipeVersion) {
      sources.set(recipeVersion, {
        isLegacyMapping: false,
        observations: candidateObservations(source),
      });
    }
  }
  for (const inventory of inventories) {
    let legacySource = inventory.approved
      ? legacySources.get(inventory.source)
      : undefined;
    if (inventory.approved && inventory.snapshot) {
      const snapshotPath = inventory.snapshot;
      if (
        !/^records\/migrations\/legacy-sources\/[a-z0-9/-]+\.txt$/u.test(
          snapshotPath,
        ) ||
        path.posix.basename(snapshotPath) !==
          `${inventory.identity.split('/')[1]}.txt` ||
        !fs.existsSync(path.join(root, snapshotPath))
      ) {
        diagnostics.push(
          `records/migrations: invalid or missing evidence snapshot for ${inventory.identity}@${inventory.version}`,
        );
        continue;
      }
      const snapshot = readRecord(root, snapshotPath, diagnostics);
      if (
        stringValue(snapshot.data.identity) ||
        frontmatterScalar(snapshot.filePath, 'version') !== inventory.oldVersion
      ) {
        diagnostics.push(
          `${snapshotPath}: evidence snapshot must be the mapped legacy version`,
        );
        continue;
      }
      if (
        legacySource &&
        fs.readFileSync(snapshot.filePath, 'utf8') !==
          fs.readFileSync(legacySource.filePath, 'utf8')
      ) {
        diagnostics.push(
          `${snapshotPath}: evidence snapshot differs from the unconverted source`,
        );
        continue;
      }
      legacySource = snapshot;
    }
    const recipeVersion = `${inventory.identity}@${inventory.version}`;
    if (legacySource && (!sources.has(recipeVersion) || inventory.snapshot)) {
      sources.set(recipeVersion, {
        isLegacyMapping: true,
        observations: candidateObservations(legacySource),
      });
    }
  }
  return sources;
}

function candidateObservations(source: SourceRecord): Set<string> {
  const observations = new Set<string>();
  for (const [type, values] of [
    ['technique', source.data.techniques],
    ['principle', source.data.principles],
  ] as const) {
    for (const value of stringList(values)) {
      observations.add(`${type}-${candidateKey(value)}`);
    }
  }
  for (const ingredient of extractObservedIngredients(source.body)) {
    observations.add(
      `ingredient-${candidateKey(normalizeObservedIngredient(ingredient))}`,
    );
  }
  for (const phase of source.body.split(/^## PHASE [A-Z]+ — .+$/gmu).slice(1)) {
    for (const output of tableAfter(phase, 'Phase Outputs')) {
      const label = output['Phase Output'];
      if (label) {
        observations.add(
          `ingredient-${candidateKey(normalizeObservedIngredient(label))}`,
        );
      }
    }
  }
  const primaryIngredient = stringValue(source.data.primary_ingredient);
  if (primaryIngredient) {
    observations.add(
      `ingredient-${candidateKey(normalizeObservedIngredient(primaryIngredient))}`,
    );
  }
  return observations;
}

function hasHistoricalCurationExemption(record: SourceRecord): boolean {
  return record.data.evidence_observation_exemption === 'historical-curation';
}

function stringList(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter(
        (item): item is string =>
          typeof item === 'string' && item.trim() !== '',
      )
    : [];
}

function extractObservedIngredients(body: string): string[] {
  const ingredients: string[] = [];
  const lines = body.split(/\r?\n/u);
  const stripQuotePrefix = (line: string): string =>
    line.replace(/^\s*(?:>\s*)*/u, '');
  let optionalSection = false;
  for (let index = 0; index < lines.length; index += 1) {
    const header = stripQuotePrefix(lines[index] ?? '');
    if (/^## /u.test(header)) {
      optionalSection = /^## (?:VARIATIONS|OPTIONAL REFINEMENTS)$/u.test(
        header,
      );
    }
    if (optionalSection) {
      const addition = /^- (?:[^:]+: )?add (.+)\.$/iu.exec(header)?.[1];
      const pairing = /^- A (?:dry )?(.+?) alongside\b/iu.exec(header)?.[1];
      if (addition) {
        ingredients.push(
          ...addition
            .replace(/\[([^\]]+)\]\([^)]*\)/gu, '$1')
            .replace(/^a tiny flake of /iu, '')
            .replace(/^(?:sliced|shaved) /iu, '')
            .replace(/ to .+$/iu, '')
            .replace(/ sparingly$/iu, '')
            .split(/ or /iu),
        );
      }
      if (pairing) ingredients.push(pairing);
    }
    const canonical = /^\|\s*Key\s*\|\s*Ingredient\s*\|\s*Quantity\s*\|/iu.test(
      header,
    );
    const legacy =
      /^\|\s*Ingredient\s*\|\s*Quantity\s*\|\s*Scaling\s*\|/iu.test(header);
    if (!canonical && !legacy) continue;
    index += 1;
    while (
      index < lines.length &&
      /^\|\s*-+/u.test(stripQuotePrefix(lines[index] ?? ''))
    )
      index += 1;
    while (index < lines.length) {
      const row = stripQuotePrefix(lines[index] ?? '').trim();
      if (!row.startsWith('|')) break;
      const value = row.split('|').slice(1, -1)[canonical ? 1 : 0]?.trim();
      if (value)
        ingredients.push(value.replace(/^\[([^\]]+)\]\([^)]*\)$/u, '$1'));
      index += 1;
    }
  }
  return [...new Set(ingredients)];
}

function candidateKey(label: string): string {
  return label
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, '-')
    .replace(/^-|-$/gu, '');
}

function normalizeObservedIngredient(raw: string): string {
  let value = raw.trim();
  const lower = value.toLowerCase();
  if (
    !value ||
    [
      'from phase',
      'dry mix',
      'wet mix',
      'prepared ',
      'reserved ',
      'assembled ',
      'baked ',
      'cooked ',
      'poached ',
      'initial bake',
      'finish temp',
      'finish time',
      'duration',
      'parameter',
      'batter per pancake',
    ].some((token) => lower.includes(token)) ||
    ['ingredient', '---'].includes(lower)
  )
    return '';
  value =
    value
      .replace(/\([^)]*\)/gu, '')
      .split(',', 1)[0]
      ?.trim() ?? '';
  value = value
    .replace(/^(prepared|reserved|assembled|baked|cooked|poached)\s+/iu, '')
    .trim()
    .replace(/^-+|-+$/gu, '')
    .trim();
  const normalized = value
    .toLowerCase()
    .replace(/&/gu, ' and ')
    .replace(/\s+/gu, ' ')
    .trim()
    .replace(/\bchillies\b/gu, 'chili')
    .replace(/\bchilies\b/gu, 'chili')
    .replace(/\bchilli\b/gu, 'chili');
  const aliases: Record<string, string> = {
    'bay leaves': 'bay leaf',
    'beef sirloin or flank': 'beef sirloin',
    cloves: 'clove',
    'coriander seeds': 'coriander seed',
    'makrut lime leaves': 'makrut lime leaf',
    shallots: 'shallot',
    'spring onions': 'spring onion',
    'whole eggs': 'egg',
    'whole egg': 'egg',
    eggs: 'egg',
    'coriander stems or roots': 'coriander roots or stems',
    'fresh red chilli': 'fresh red chili',
  };
  return (
    aliases[normalized] ??
    (/^fresh red chili(?:es)?$/u.test(normalized)
      ? 'fresh red chili'
      : normalized)
  );
}

function hasNonemptySection(body: string, heading: string): boolean {
  const section = new RegExp(
    `^## ${heading}\\s*\\n\\s*\\n([\\s\\S]*?)(?=^## |(?![\\s\\S]))`,
    'mu',
  ).exec(body);
  return Boolean(section?.[1].trim());
}

function frontmatterScalar(filePath: string, key: string): string | undefined {
  const raw = fs.readFileSync(filePath, 'utf8');
  const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---/u.exec(raw)?.[1];
  if (!frontmatter) {
    return undefined;
  }
  const match = new RegExp(`^${key}:\\s*(.+?)\\s*$`, 'mu').exec(frontmatter);
  return match?.[1].replace(/^['"]|['"]$/gu, '').trim();
}

function positiveInteger(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value > 0
    ? value
    : undefined;
}

function positiveIntegerText(value: string | undefined): number | undefined {
  return value && /^\d+$/u.test(value)
    ? positiveInteger(Number(value))
    : undefined;
}

function positiveNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

function stringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : [];
}

function isIdentityOfType(value: unknown, type: ContentType): boolean {
  return (
    typeof value === 'string' &&
    value.startsWith(`${type}/`) &&
    IDENTITY_PATTERN.test(value)
  );
}

function isKnowledgeIdentity(value: unknown): value is string {
  return (
    isIdentityOfType(value, 'ingredient') ||
    isIdentityOfType(value, 'technique') ||
    isIdentityOfType(value, 'principle')
  );
}

function isRecipeIdentity(value: unknown): value is string {
  return isIdentityOfType(value, 'recipe');
}

function isRecipeRoute(value: string): boolean {
  return /^\/recipes\/[a-z0-9]+(?:-[a-z0-9]+)*\/$/u.test(value);
}

function identityType(identity: string): KnowledgeType {
  return identity.split('/')[0] as KnowledgeType;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function unquoteCode(value: string | undefined): string | undefined {
  return value?.replace(/^`|`$/gu, '').trim() || undefined;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
