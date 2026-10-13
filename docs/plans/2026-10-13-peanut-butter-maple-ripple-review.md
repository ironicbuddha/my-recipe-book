# Peanut Butter and Maple Ripple Ice Cream — local review

Prepared on 2026-10-13. Image approved by Carlo on 2026-10-13; Recipe Version 1 promoted by Carlo on 2026-10-13; local preparation complete.

- [Original supplied source](../../recipes-tmp/peanut-butter-and-maple-ripple-ice-cream.md)
- [Canonical Recipe](../../recipes/2026-10-13%20-%20Peanut%20Butter%20and%20Maple%20Ripple%20Ice%20Cream.md)
- [Preserved reviewed draft](../../records/promotions/draft-sources/peanut-butter-and-maple-ripple-ice-cream@1.txt)
- [Exact image prompt](../../publisher/recipe-image-prompts/peanut-butter-and-maple-ripple-ice-cream.md)
- [Local review page](../../output/recipe-image-review/peanut-butter-and-maple-ripple-ice-cream-review.html)
- [Generated image candidate](../../output/recipe-image-review/peanut-butter-and-maple-ripple-ice-cream-draft-v1.png)

## Recipe review

The original source is preserved unchanged. The proposal uses the Recipe template, first-use Ingredient Uses, a single 300 g whole-milk scaling basis, two-decimal percentages, semantic Phases and Recipe-level Failure Modes. Sugar is split into two 35 g Uses. Vanilla extract selects one of the source's permitted alternatives. Ripple salt retains the source's 0.5–1 g range as a discretionary Use; optional respin milk is also discretionary.

The proposal covers the plain peanut butter and maple ripple recipe. Chocolate, pecan, praline and extra-salty variations remain in the original source for separate review; they are not combined into this version or image.

Carlo approved establishing `ingredient/smooth-peanut-butter` and its proposed note on 2026-10-13. The Ingredient note and Curation record are now present, and the Recipe reference resolves to this curated Ingredient.

Carlo reported approximately 750 ml finished yield using a Cuisinart Freeze Wand, with no ingredient or method changes. The base weighs 816.5 g without vanilla, or 818.5 g with it, before the ripple and any respin milk. Container capacity and exact programme names were not supplied. The draft retains the source's generic frozen-block instructions; machine-specific instructions have not been inferred from the report.

A [Completed retrospective whole-Recipe Experiment](../../experiments/2026-10-13%20-%20Peanut%20Butter%20and%20Maple%20Ripple%20Ice%20Cream%20Retrospective%20Trial.md) now records Carlo's report for Version 1: no changes, approximately 750 ml yield, excellent texture and successful mix-ins. The cooking date and separate flavour/ribbon observations remain unknown. Carlo explicitly accepted promotion on 2026-10-13.

## Approved promotion

Carlo accepted Recipe Version 1 as canonical on the strength of his reported successful whole-recipe trial. Supporting Experiment: `experiment/peanut-butter-maple-ripple-retrospective-v1`.

Accepted rationale: Carlo followed the recipe without changes, reported approximately the stated yield, described excellent texture and confirmed that mix-ins worked well. Ingredient Curation and image approval are complete.

Accepted known shortcomings: this is one retrospective user-reported trial. Cooking date, detailed temperatures/timings, exact programme names, container capacity, optional inclusion identities, separate peanut/maple flavour observations, ribbon appearance, storage performance and repeatability are not documented. Optional variations have no separately scoped evidence.

The [Promotion Record](../../records/promotions/peanut-butter-and-maple-ripple-ice-cream@1.md), canonical Recipe and approved public image asset are prepared locally. The reviewed draft is preserved as an exact `.txt` snapshot to avoid duplicate exact Recipe Versions in the library. A local draft checkpoint was required by the Promotion history validator and recorded as `b0cb4ef` on branch `recipe/peanut-butter-maple-ripple-review`. Carlo authorized shipping this approved recipe to production after local review. The release uses the repository gate and preserves the prior draft checkpoint.

## Approved ingredient decision

Recommendation: establish `ingredient/smooth-peanut-butter` as a distinct Ingredient. Roasted peanuts are not an equivalent target: the recipe uses a smooth prepared paste and specifically recommends a commercial emulsified product.

Ingredient note approved by Carlo:

```md
---
title: "Smooth peanut butter"
identity: ingredient/smooth-peanut-butter
---

## Functional Profile

Smooth peanut butter contributes roasted peanut flavour and substantial fat to the custard base. Commercial emulsified peanut butter behaves more predictably in this recipe than natural peanut butter.

## Handling

Use smooth peanut butter. Blend it into the hot cooked custard for 30–60 s until the base is smooth, glossy and emulsified, avoiding excessive aeration.

## Culinary Use

In peanut butter custard ice cream, peanut butter is the primary flavour. Keep the maple ripple separate from the emulsified base so that maple appears in concentrated ribbons and pockets.
```

Provenance: the supplied recipe's Peanut Butter Incorporation, Notes and Target Result sections. Carlo approved the note and establish-subject decision on 2026-10-13. See [the Curation record](../../records/curation/ingredient-smooth-peanut-butter.md) and [Ingredient note](../../ingredients/Ingredient%20-%20Smooth%20peanut%20butter.md).

## Image review

Generated with the built-in image generator using `src/assets/recipes/_reference.png` for photographic treatment. The candidate shows three tan peanut butter scoops, embedded amber maple seams and a plain white bowl on a pale studio background, without the source's optional inclusions. It depicts an intended result, not a completed cooking trial. Carlo approved the image on 2026-10-13: “image is fine.”

The candidate and standalone page are local artifacts under ignored `output/`. The approved image is installed locally at `src/assets/recipes/peanut-butter-and-maple-ripple-ice-cream.png`; its SHA-256 matches the candidate: `6e6e1c7044bc3fc8dc8b8ce170e84785c8dbae3f182758f7409996457c6c829d`. The installed image is part of the authorized release scope.

## Verification

`make validate` passed after promotion: 57 canonical recipes, 362 Knowledge Notes and 28 Completed Experiments. Recipe Version 1 is canonical and publication eligible. Its reviewed draft snapshot and canonical Markdown both have SHA-256 `6c8c24b048fcf4fb75328a5675089ab871a8d1eabcaaa687c593649b0f25baa1`.

Original source SHA-256: `71e9460e1c3d65c0333cc95d98681d142d466f741d0404e474c258d32c248dfd`.

`pnpm check` passed (lint, Astro typecheck, static build and content validation). The generated canonical page includes the approved hero, the curated peanut butter link and Failure Modes. Canonical and preserved-draft hashes match; installed and approved-image hashes match.

The full `pnpm release:verify` gate passed before publication: 6 test files, 85 tests, coverage thresholds, validation, lint, typecheck and a fresh 455-page static build. The repository pre-commit script also passed. Original source whitespace consists of intentional Markdown hard breaks; its bytes and recorded SHA-256 remain unchanged.
