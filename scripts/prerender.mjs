import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const escapeText = value => String(value ?? '')
  .replaceAll('&', '&amp;')
  .replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;')
  .replaceAll('"', '&quot;')
  .replaceAll("'", '&#39;');

const escapeAttribute = escapeText;

// Data files are trusted content and may contain intentional inline HTML. Escape
// all surrounding text while preserving those author-supplied tags.
function richHTML(value) {
  const tags = [];
  const tokenized = String(value ?? '').replace(/<[^>]+>/g, tag => `\u0000${tags.push(tag) - 1}\u0000`);
  return escapeText(tokenized).replace(/\u0000(\d+)\u0000/g, (_, index) => tags[Number(index)]);
}

async function readJSON(relativePath) {
  return JSON.parse(await readFile(path.join(root, relativePath), 'utf8'));
}

function projectMarkup(item, includeAnchor = false) {
  const id = includeAnchor ? ` id="${escapeAttribute(item.url.replace('#', ''))}"` : '';
  return `<article class="project-card"${id} data-tags="${escapeAttribute(item.tags.join('|').toLowerCase())}">
    <img src="${escapeAttribute(item.image)}" alt="${escapeAttribute(item.alt)}" loading="lazy">
    <div class="card-body"><h3>${escapeText(item.title)}</h3><p>${richHTML(item.description)}</p></div>
  </article>`;
}

function peopleMarkup(people) {
  const links = person => (person.links || []).map(link => {
    if (link.type === 'github') return `<a class="person-icon-link" href="${escapeAttribute(link.url)}" target="_blank" rel="noopener" aria-label="${escapeAttribute(person.name)} GitHub"><img src="assets/logo/github-mark-120px-plus_orig.png" alt=""></a>`;
    if (link.type === 'linkedin') return `<a class="person-icon-link" href="${escapeAttribute(link.url)}" target="_blank" rel="noopener" aria-label="${escapeAttribute(person.name)} LinkedIn"><img src="assets/logo/linkedin-logo_orig.png" alt=""></a>`;
    return `<a class="person-text-link" href="${escapeAttribute(link.url)}" target="_blank" rel="noopener">${escapeText(link.label)}</a>`;
  }).join('');
  const role = person => [person.position, person.affiliation].filter(Boolean).map(escapeText).join(', ');
  const bio = person => String(person.bio ?? '').split(/\n\s*\n/).map(paragraph => `<p>${richHTML(paragraph)}</p>`).join('');
  const pi = people.find(person => person.group === 'pi');
  const piCard = pi ? `<article class="pi-card"><img src="${escapeAttribute(pi.photo)}" alt="${escapeAttribute(pi.alt)}"><div class="card-body"><p class="eyebrow">Principal Investigator</p><h2>${escapeText(pi.name)}</h2><p class="person-position">${role(pi)}</p>${bio(pi)}<div class="person-links">${links(pi)}</div></div></article>` : '';
  const members = people.map(person => `<article class="person-card"><img src="${escapeAttribute(person.photo)}" alt="${escapeAttribute(person.alt)}" loading="lazy"><div class="card-body"><h3>${escapeText(person.name)}</h3><p class="person-position">${role(person)}</p>${bio(person)}<div class="person-links">${links(person)}</div></div></article>`).join('');
  return { piCard, members };
}

function parseBibTeX(text) {
  return [...text.matchAll(/@\w+\s*\{[^,]+,([\s\S]*?)\n\}/g)].map(match => {
    const fields = {};
    for (const field of match[1].matchAll(/(\w+)\s*=\s*\{([\s\S]*?)\}\s*,?/g)) fields[field[1].toLowerCase()] = field[2].replace(/\s+/g, ' ').trim();
    return fields;
  });
}

function publicationsMarkup(publications) {
  let year = '';
  return publications.map(pub => {
    const heading = pub.year !== year ? `<h2 class="pub-year">${escapeText(year = pub.year)}</h2>` : '';
    const venue = pub.journal || pub.publisher || '';
    const linkMap = [['url', 'Paper'], ['doi', 'DOI'], ['pdf', 'PDF'], ['code', 'Code'], ['data', 'Data']];
    const links = linkMap.filter(([key]) => pub[key]).map(([key, label]) => `<a href="${escapeAttribute(key === 'doi' ? `https://doi.org/${pub[key]}` : pub[key])}">${label}</a>`).join('');
    return `${heading}<article class="publication"><div><h3>${escapeText(pub.title)}</h3><p>${escapeText(pub.author)}</p><p class="pub-meta">${escapeText(venue)}${venue ? ' · ' : ''}${escapeText(pub.year)}${pub.keywords ? ` · ${escapeText(pub.keywords)}` : ''}</p></div><div class="pub-links">${links}</div></article>`;
  }).join('');
}

function resourcesMarkup(items) {
  return items.map((item, index) => `<article class="resource-card"><div class="resource-icon" aria-hidden="true">${String(index + 1).padStart(2, '0')}</div><div><p class="eyebrow">${escapeText(item.category)}</p><h3>${escapeText(item.title)}</h3><p>${richHTML(item.description)}</p><a class="text-link" href="${escapeAttribute(item.url)}">${escapeText(item.linkLabel)}</a></div></article>`).join('');
}

function filtersMarkup(items) {
  const tags = [...new Set(items.flatMap(item => item.tags))].sort();
  return `<button class="filter-button is-active" data-filter="all">All</button>${tags.map(tag => `<button class="filter-button" data-filter="${escapeAttribute(tag.toLowerCase())}">${escapeText(tag)}</button>`).join('')}`;
}

function findContainerEnd(html, contentStart) {
  const tagPattern = /<\/?div\b[^>]*>/gi;
  tagPattern.lastIndex = contentStart;
  let depth = 1;
  for (let match; (match = tagPattern.exec(html));) {
    depth += match[0].startsWith('</') ? -1 : 1;
    if (depth === 0) return { contentEnd: match.index, closeEnd: tagPattern.lastIndex };
  }
  throw new Error('Could not find closing </div> for prerender target.');
}

function fillContainer(html, attribute, markup) {
  const startMarker = `<!-- prerender:${attribute}:start -->`;
  const endMarker = `<!-- prerender:${attribute}:end -->`;
  const markerPattern = new RegExp(`${startMarker.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[\\s\\S]*?${endMarker.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`);
  const block = `${startMarker}${markup}${endMarker}`;
  let output = html;

  if (markerPattern.test(output)) {
    output = output.replace(markerPattern, block);
  } else {
    const openingPattern = new RegExp(`<div\\b[^>]*\\b${attribute}\\b[^>]*>`, 'i');
    const opening = openingPattern.exec(output);
    if (!opening) return output;
    const contentStart = opening.index + opening[0].length;
    const { contentEnd } = findContainerEnd(output, contentStart);
    output = `${output.slice(0, contentStart)}${block}${output.slice(contentEnd)}`;
  }

  const openingPattern = new RegExp(`<div\\b[^>]*\\b${attribute}\\b[^>]*>`, 'i');
  output = output.replace(openingPattern, opening => opening.replace(/\s+data-loading(?=\s|>)/, ''));
  return output;
}

async function updatePage(relativePath, replacements) {
  const fullPath = path.join(root, relativePath);
  let html = await readFile(fullPath, 'utf8');
  for (const [attribute, markup] of replacements) html = fillContainer(html, attribute, markup);
  await writeFile(fullPath, html);
}

const [people, projects, resources, bibtex] = await Promise.all([
  readJSON('data/people.yml'),
  readJSON('data/projects.yml'),
  readJSON('data/resources.yml'),
  readFile(path.join(root, 'data/publications.bib'), 'utf8'),
]);
const peopleHTML = peopleMarkup(people);
const publications = parseBibTeX(bibtex).sort((a, b) => Number(b.year) - Number(a.year));

await updatePage('people.html', [
  ['data-people-pi', peopleHTML.piCard],
  ['data-people-members', peopleHTML.members],
]);
await updatePage('projects.html', [
  ['data-project-filters', filtersMarkup(projects)],
  ['data-projects', projects.map(item => projectMarkup(item, true)).join('')],
]);
await updatePage('publications.html', [
  ['data-publications', publicationsMarkup(publications)],
]);
await updatePage('resources.html', [
  ['data-resources', resourcesMarkup(resources)],
]);
