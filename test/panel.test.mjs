// Offline tests for the admin panel in src/admin/preview-status.js: it runs
// in a sandbox against an in-memory GitHub. Run with: node --test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const SOURCE = readFileSync(new URL('../src/admin/preview-status.js', import.meta.url), 'utf8');
const REPO = 'owner/site';

function load(fetch) {
  const node = () => ({ style: {}, append() {}, appendChild() {}, setAttribute() {} });
  const window = {};
  vm.runInNewContext(SOURCE, {
    window,
    fetch: async (url, init) => (new URL(url).origin === 'https://api.github.com' ? fetch(url, init) : { json: async () => ({}) }),
    document: { createElement: node, getElementById: () => null, body: node() },
    setInterval() {},
    setTimeout() {},
  });
  return window.CybertronPanel;
}

// commits: sha -> { files: {path: blobSha}, parents: [] }
function fakeGitHub({ branch = 'preview', head, commits, pulls }) {
  const refs = { [branch]: head };
  pulls.forEach((pr) => { refs[pr.head.ref] = pr.head.sha; });
  const writes = [];
  const trees = {};
  const ancestors = (sha) => [sha, ...commits[sha].parents.flatMap(ancestors)];
  const reply = (body, status = 200) => ({ ok: status < 300, status, json: async () => body });
  const api = async (url, init = {}) => {
    const { pathname, searchParams } = new URL(url);
    const path = decodeURIComponent(pathname.replace(`/repos/${REPO}`, ''));
    const method = init.method || 'GET';
    const body = init.body ? JSON.parse(init.body) : null;
    if (method !== 'GET') writes.push({ method, path, body });
    let m;
    if (path === '/pulls') return reply(pulls.filter((pr) => pr.base.ref === searchParams.get('base')));
    if ((m = /^\/pulls\/(\d+)$/.exec(path))) {
      const pr = pulls.find((p) => p.number === Number(m[1]));
      return reply({ merged: ancestors(refs[branch]).includes(pr.head.sha) });
    }
    if ((m = /^\/git\/ref\/heads\/(.+)$/.exec(path))) return refs[m[1]] ? reply({ object: { sha: refs[m[1]] } }) : reply({}, 404);
    if ((m = /^\/git\/trees\/(.+)$/.exec(path))) {
      return reply({ tree: Object.entries(commits[m[1]].files).map(([p, sha]) => ({ path: p, sha, mode: '100644', type: 'blob' })) });
    }
    if ((m = /^\/compare\/(\w+)\.\.\.(\w+)$/.exec(path))) {
      const base = ancestors(m[1]);
      return reply({ merge_base_commit: { sha: ancestors(m[2]).find((sha) => base.includes(sha)) } });
    }
    if (path === '/git/trees') {
      const files = { ...commits[body.base_tree.slice('tree-'.length)].files };
      body.tree.forEach((e) => { if (e.sha) files[e.path] = e.sha; else delete files[e.path]; });
      trees.new = files;
      return reply({ sha: 'tree-new' }, 201);
    }
    if ((m = /^\/git\/commits\/(.+)$/.exec(path))) return reply({ tree: { sha: `tree-${m[1]}` } });
    if (path === '/git/commits') {
      commits.published = { files: trees.new, parents: body.parents };
      return reply({ sha: 'published' }, 201);
    }
    if ((m = /^\/git\/refs\/heads\/(.+)$/.exec(path))) {
      if (method === 'DELETE') { delete refs[m[1]]; return reply(null, 204); }
      if (!commits[body.sha].parents.includes(refs[m[1]]) || body.force) return reply({}, 422);
      refs[m[1]] = body.sha;
      return reply({});
    }
    return reply({}, 404);
  };
  return { api, refs, writes, commits };
}

const pr = (number, slug, sha, extra = {}) => ({
  number,
  base: { ref: 'preview' },
  head: { ref: `cms/students/${slug}`, sha, repo: { full_name: REPO } },
  labels: [],
  ...extra,
});

const commit = (files, ...parents) => ({ files, parents });

function scenario() {
  return {
    head: 'now',
    commits: {
      start: commit({ 'a.json': 'a1', 'b.json': 'b1', 'old.jpg': 'o1' }),
      now: commit({ 'a.json': 'a1', 'b.json': 'b2', 'old.jpg': 'o1' }, 'start'),
      amy: commit({ 'a.json': 'a2', 'b.json': 'b1', 'new.json': 'n1' }, 'start'), // edits, adds, deletes
      ben: commit({ 'a.json': 'a1', 'b.json': 'b3', 'old.jpg': 'o1' }, 'start'), // clashes with `now`
      cal: commit({ 'a.json': 'a1', 'b.json': 'b1', 'old.jpg': 'o1', 'c.json': 'c1' }, 'start'),
    },
    pulls: [
      pr(1, 'amy', 'amy', { labels: [{ name: 'decap-cms/pending_publish' }] }),
      pr(2, 'ben', 'ben'),
      pr(3, 'cal', 'cal'),
      pr(4, 'fork', 'cal', { head: { ref: 'cms/students/fork', sha: 'cal', repo: { full_name: 'other/site' } } }),
      pr(5, 'main', 'cal', { base: { ref: 'main' } }),
    ],
  };
}

const noWait = async () => {};

test('reads repo and branch from config.yml', () => {
  const panel = load();
  const yaml = 'backend:\n  name: github\n  repo: owner/site   # note\n  branch: feat/x\n\ncollections:\n  - branch: no\n';
  assert.deepEqual({ ...panel.parseBackend(yaml) }, { repo: 'owner/site', branch: 'feat/x' });
  assert.equal(panel.parseBackend('collections: []'), null);
});

test('plan lists only this branch\'s own drafts and changes nothing', async () => {
  const gh = fakeGitHub(scenario());
  const plan = await load(gh.api).planPublish('t', REPO, 'preview');
  assert.deepEqual(JSON.parse(JSON.stringify(plan.drafts.map((d) => [d.number, d.status, !!d.problem]))), [[1, 'Ready', false], [2, 'Draft', true], [3, 'Draft', false]]);
  assert.match(plan.drafts[1].problem, /b\.json/);
  assert.equal(gh.writes.length, 0);
});

test('publishes the chosen drafts as one commit and removes their branches', async () => {
  const gh = fakeGitHub(scenario());
  const panel = load(gh.api);
  const plan = await panel.planPublish('t', REPO, 'preview');
  const result = await panel.publishDrafts('t', plan, [1, 2, 3], noWait);
  assert.equal(result.published, 2); // the clashing one is never published
  assert.equal(gh.refs.preview, 'published');
  assert.deepEqual(gh.commits.published.parents, ['now', 'amy', 'cal']);
  // b.json keeps the newer value: amy did not change it.
  assert.deepEqual(gh.commits.published.files, { 'a.json': 'a2', 'b.json': 'b2', 'new.json': 'n1', 'c.json': 'c1' });
  assert.equal(gh.writes.filter((w) => w.method === 'PATCH').length, 1);
  assert.equal(gh.refs['cms/students/amy'], undefined);
  assert.equal(gh.refs['cms/students/ben'], 'ben');
  assert.equal(result.leftover.length, 0);
});

test('publishes nothing when the branch moved after the plan', async () => {
  const gh = fakeGitHub(scenario());
  const panel = load(gh.api);
  const plan = await panel.planPublish('t', REPO, 'preview');
  gh.commits.other = commit({}, 'now');
  gh.refs.preview = 'other';
  await assert.rejects(panel.publishDrafts('t', plan, [1], noWait), /Nothing was published/);
  assert.equal(gh.refs.preview, 'other');
  assert.equal(gh.refs['cms/students/amy'], 'amy');
});

test('keeps a branch that was saved again while publishing', async () => {
  const gh = fakeGitHub(scenario());
  const panel = load(gh.api);
  const plan = await panel.planPublish('t', REPO, 'preview');
  gh.refs['cms/students/amy'] = 'newer';
  const result = await panel.publishDrafts('t', plan, [1], noWait);
  assert.equal(result.leftover.join(), 'students / amy');
  assert.equal(gh.refs['cms/students/amy'], 'newer');
});

test('refuses two drafts that set one file differently', async () => {
  const s = scenario();
  s.commits.cal.files['a.json'] = 'a9';
  const gh = fakeGitHub(s);
  const panel = load(gh.api);
  const plan = await panel.planPublish('t', REPO, 'preview');
  await assert.rejects(panel.publishDrafts('t', plan, [1, 3], noWait), /both change a\.json/);
  assert.equal(gh.writes.length, 0);
});

test('Cloudflare status ignores trouble outside what a site uses', () => {
  const panel = load();
  const components = [
    { id: 'g', name: 'Cloudflare Sites and Services', group: true },
    { name: 'Pages', group_id: 'g', status: 'operational' },
    { name: 'WARP', group_id: 'g', status: 'degraded_performance' },
    { name: 'Lagos, Nigeria', group_id: 'x', status: 'partial_outage' },
  ];
  assert.equal(panel.cloudflareHealth({ components }).icon, '✅');
  components[1].status = 'major_outage';
  assert.equal(panel.cloudflareHealth({ components }).text, 'Pages major outage');
  assert.equal(panel.cloudflareHealth({ components: [] }).text, 'Could not check');
});

test('the button counts this branch\'s drafts', async () => {
  const gh = fakeGitHub(scenario());
  const panel = load(gh.api);
  assert.equal((await panel.listDrafts('t', REPO, 'preview')).length, 3);
  assert.equal(panel.buttonLabel(3), 'Bulk Publish All 3 Drafts');
  assert.equal(panel.buttonLabel(1), 'Bulk Publish 1 Draft');
  assert.equal(panel.buttonLabel(null), 'Bulk Publish Drafts');
  assert.equal(gh.writes.length, 0);
});
