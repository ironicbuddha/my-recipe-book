import { readFile, writeFile } from 'node:fs/promises';
import matter from 'gray-matter';
import MarkdownIt from 'markdown-it';

const source = await readFile('recipes-tmp/oven-braised-beef-chilli-with-black-beans.md', 'utf8');
const { data, content } = matter(source);
const markdown = new MarkdownIt();
const recipe = markdown.render(content.replace(/\[([^\]]+)\]\(ref:[^)]+\)/g, '$1'));
await writeFile('dist/issue-61-review.html', `<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex,nofollow"><title>${data.title}</title>
<style>body{max-width:64rem;margin:auto;padding:1.5rem;color:#28241e;background:#fffdf8;font:1rem/1.55 system-ui}h1,h2{font-family:Georgia,serif}h2{margin-top:2.5rem}table{display:block;overflow:auto;border-collapse:collapse}th,td{padding:.45rem;text-align:left;border-bottom:1px solid #ccc}li+li{margin-top:.3rem}</style>
<main><p>Recipe review · Issue #61</p><h1>${data.title}</h1><p>${data.yield}. Scale basis: 500 g beef chuck.</p>${recipe}</main></html>`);
