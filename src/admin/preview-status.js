// External script (not inline) — an earlier inline <script> block in this
// same file mysteriously never reached the browser despite the server
// confirmed serving it (never root-caused). An external file loaded via
// <script src="..."> is far easier to verify directly (Network tab shows
// a plain 200/404), so that's the pattern used here.
//
// Decap's own native "Check for Preview" UI doesn't surface a live
// building-vs-ready state in any visible way (confirmed directly: no
// indicator shows at all while a build is in progress, even though a real
// `pending` commit status is posted correctly — see functions/github-webhook.js).
// So instead of relying on that, this polls the same Cloudflare-backed
// lookup functions/preview-url.js already exposes, and shows a small,
// dismissible, non-disruptive notice once the build for this Save
// actually finishes — no forced reload, no guessing.

(function () {
  function branchForEntry(entry) {
    // Mirrors Decap's own editorial-workflow branch naming
    // (cms/<collection>/<slug>) by reading it off the entry's file path —
    // works the same for folder collections (src/content/posts/my-post.json)
    // and file collections (src/content/settings/site.json) since both
    // reduce to "second-to-last path segment" + "filename without
    // extension".
    const path = entry.get('path');
    if (!path) return null;
    const parts = path.split('/');
    if (parts.length < 2) return null;
    const collection = parts[parts.length - 2];
    const slug = parts[parts.length - 1].replace(/\.[^.]+$/, '');
    return `cms/${collection}/${slug}`;
  }

  function timestamp() {
    return new Date().toLocaleTimeString([], { hour12: true });
  }

  // Fixed box, bottom-left corner -- originally a full-width bar pinned
  // to the very top of the viewport, but that covered up whatever Decap
  // itself renders up there (its own header/toolbar), a real reported
  // problem. Bottom-left specifically so it doesn't collide with the
  // GitHub/Cloudflare service-status widget, which lives bottom-right
  // (see the bottom of this file) -- the two are independent, unrelated
  // pieces of status and shouldn't visually compete for the same corner.
  // Stacked/multiline (flex-direction:column) rather than one long
  // horizontal row, so a note+link don't force the box wider than it
  // needs to be.
  function showNotice(message, url, note) {
    const existing = document.getElementById('preview-status-notice');
    if (existing) existing.remove();

    const notice = document.createElement('div');
    notice.id = 'preview-status-notice';
    notice.style.cssText =
      'position:fixed;bottom:12px;left:12px;z-index:9999;max-width:340px;' +
      'background:#1a1a1a;color:#fff;padding:12px 16px;border-radius:6px;' +
      'font:14px -apple-system,sans-serif;box-shadow:0 2px 8px rgba(0,0,0,0.3);' +
      'display:flex;flex-direction:column;align-items:flex-start;gap:6px;';

    const header = document.createElement('div');
    header.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:10px;width:100%;';

    const text = document.createElement('span');
    text.textContent = `[${timestamp()}] ${message}`;
    header.appendChild(text);

    const close = document.createElement('button');
    close.textContent = '✕';
    close.style.cssText = 'background:none;border:none;color:#aaa;cursor:pointer;font-size:14px;flex-shrink:0;';
    close.onclick = () => notice.remove();
    header.appendChild(close);

    notice.appendChild(header);

    if (note) {
      const noteEl = document.createElement('span');
      noteEl.textContent = note;
      noteEl.style.cssText = 'color:#aaa;font-size:12px;';
      notice.appendChild(noteEl);
    }

    if (url) {
      const link = document.createElement('a');
      link.href = url;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.textContent = 'Open →';
      link.style.cssText = 'color:#4fc3f7;font-weight:600;text-decoration:underline;white-space:nowrap;';
      notice.appendChild(link);
    }

    document.body.appendChild(notice);
    return notice;
  }

  async function fetchDeployment(branch, afterId) {
    const url = afterId
      ? `/preview-url?branch=${encodeURIComponent(branch)}&after_id=${afterId}`
      : `/preview-url?branch=${encodeURIComponent(branch)}`;
    // Belt-and-suspenders alongside the function's own Cache-Control:
    // no-store — this is polled data, never safe to serve from any cache.
    const res = await fetch(url, { cache: 'no-store' });
    return res.json();
  }

  // Every Save starts its own independent poll loop that can run for up
  // to 2 minutes. Without this, saving again before an earlier loop
  // finishes leaves BOTH loops running — and since they all write to the
  // same notice element, whichever one happens to finish last simply
  // overwrites it, regardless of which Save it was actually about. In
  // testing this produced exactly the confusing symptom of a "ready"
  // notice popping up suspiciously fast after a new Save: it was really
  // an earlier, unrelated loop finishing up and stomping over the new
  // "Building…" message. Each new Save bumps this counter and stamps its
  // own loop with the value at the time; a loop that finds its stamp no
  // longer matches the current generation silently abandons its result
  // instead of showing it — it's been superseded by a newer Save.
  let generation = 0;

  async function pollUntilReady(branch, baselineId, myGeneration, attempt, startedAt) {
    attempt = attempt || 0;
    if (myGeneration !== generation) return; // superseded — abandon quietly
    try {
      // Passing the pre-Save baseline id as after_id is what makes this
      // precise: the endpoint only accepts a deployment strictly NEWER
      // than the baseline (by Cloudflare's own timestamps), not merely
      // "not literally that one id" — with several older deployments
      // typically sitting around from prior saves, the earlier
      // single-id-exclusion version could fall through to one of THOSE
      // and report it as ready, regardless of how long the real new
      // build actually took.
      const data = await fetchDeployment(branch, baselineId);
      if (myGeneration !== generation) return; // superseded while awaiting
      if (data.status === 'success' && data.url) {
        // The build itself is genuinely done at this point (verified
        // directly against Cloudflare's own build logs), but the branch
        // alias URL can take up to another ~20-30s to fully propagate
        // across Cloudflare's edge network afterward — a real, separate
        // step, not something our code controls. Said plainly here so a
        // couple of refreshes right after this isn't mistaken for a bug.
        showNotice(
          '✅ Build ready:',
          data.url,
          'Content may take another ~1-2 min to fully appear everywhere (CDN propagation) — a refresh or two is normal.'
        );
        return;
      }
      if (data.status === 'failure') {
        showNotice('❌ Preview build failed — check GitHub for details.', null);
        return;
      }
      // 'not_found' means Cloudflare hasn't created a record for the new
      // build yet — the exact case that used to report "ready" instantly
      // by falling back to the baseline's already-successful status.
    } catch (e) {
      // fall through to retry below
    }
    // Cloudflare builds in this project have taken up to ~40s in testing;
    // poll every 5s for up to 2 minutes before giving up.
    if (attempt < 24) {
      showNotice('Building deploy preview…', null, `Started ${startedAt} — typically takes 1-2 min total.`);
      setTimeout(() => pollUntilReady(branch, baselineId, myGeneration, attempt + 1, startedAt), 5000);
    } else if (myGeneration === generation) {
      showNotice('Still building after 2 minutes — check GitHub directly.', null);
    }
  }

  // Baselines captured in `preSave` (see below), keyed by branch, and
  // consumed once by the matching `postSave` handler.
  //
  // Bug found on a fast-building project (real build finished in ~23s):
  // capturing the baseline in `postSave` — as an earlier version of this
  // file did — is a genuine race, not just theoretically. `postSave` only
  // fires *after* Decap has already created the branch, committed the
  // file, and opened the PR — all of which is what triggers Cloudflare's
  // build in the first place. On a slow-enough build there's always been
  // time for the `postSave` baseline fetch to run before Cloudflare's own
  // deployment record appears, so this never surfaced. On a fast build, the
  // baseline fetch can lose that race and capture the *new* deployment as
  // its own baseline — after which every poll asks for something "strictly
  // newer than baseline" that will never exist, and the whole 2-minute
  // poll silently burns down to "Still building… check GitHub directly"
  // even though the real build already succeeded, often in seconds.
  // `preSave` fires before Decap does anything — the branch/commit/PR (and
  // therefore any Cloudflare build) cannot possibly exist yet when this
  // runs, so capturing the baseline here is race-proof regardless of how
  // fast the build turns out to be.
  const pendingBaselines = new Map();

  if (window.CMS && typeof window.CMS.registerEventListener === 'function') {
    window.CMS.registerEventListener({
      name: 'preSave',
      handler: async ({ entry }) => {
        const branch = branchForEntry(entry);
        if (!branch) return;
        let baselineId = null;
        try {
          const baseline = await fetchDeployment(branch);
          baselineId = baseline.id || null;
        } catch (e) {
          // No baseline (e.g. first-ever build for this branch, or a
          // transient fetch error) — fine, exclude_id=null just means
          // "accept whatever's newest", same as before this feature.
        }
        pendingBaselines.set(branch, baselineId);
        // Deliberately returns undefined (no return statement at all) —
        // NOT `entry`. Decap's own preSave handling
        // (invokeEventWithEntry -> Er in decap-cms-core) treats a
        // preSave handler's return value, if not `undefined`, as the
        // entry's new `data` field via `entry.set("data", returnValue)` —
        // confirmed directly against decap-cms-core's bundled source, not
        // assumed. Returning the whole `entry` object here (an earlier
        // draft of this fix did exactly that) would have nested the
        // entire entry inside its own `data` field on every single Save,
        // silently corrupting saved content. This handler only observes
        // the entry for a side effect (capturing the baseline) and must
        // never modify it, so `undefined` — "leave the entry exactly as
        // it is" — is the only correct return value.
      },
    });

    window.CMS.registerEventListener({
      name: 'postSave',
      handler: async ({ entry }) => {
        const branch = branchForEntry(entry);
        if (!branch) return;
        const myGeneration = ++generation;
        const startedAt = timestamp();
        showNotice('Building deploy preview…', null, `Started ${startedAt} — typically takes 1-2 min total.`);
        // Consume the baseline preSave captured for this exact branch. If
        // for some reason none exists (e.g. preSave didn't fire — older
        // Decap version, or this save raced a page load), fall back to
        // null: "accept whatever's newest" is a safe degradation, just
        // without the same race protection.
        const baselineId = pendingBaselines.has(branch) ? pendingBaselines.get(branch) : null;
        pendingBaselines.delete(branch);
        pollUntilReady(branch, baselineId, myGeneration, 0, startedAt);
      },
    });
  }

  // Bulk Publish (functions/admin/bulk-publish-api.js) can suspend preview
  // builds project-wide while "Bulk Mode" is on -- if an editor enables
  // it and never comes back to publish/disable it, every future Save
  // from ANYONE, not just that editor, silently stops getting preview
  // builds until someone notices. This is a cheap, separate check (not
  // tied to any Save) so that risk is visible to every editor on every
  // /admin page load, not just whoever happens to visit the bulk-publish
  // page itself. A failure here (e.g. the endpoint 500s because
  // CF_PAGES_EDIT_TOKEN isn't configured yet) is silently ignored --
  // this is a convenience banner, not a load-bearing check, and
  // shouldn't itself become a source of noisy errors on every admin page
  // load for a project that hasn't set up Bulk Publish's env vars at all.
  fetch('/admin/bulk-publish-api', { cache: 'no-store' })
    .then((res) => res.json())
    .then((data) => {
      if (data.bulkModeOn) {
        showNotice(
          '⚠️ Bulk Mode is ON',
          null,
          'No Save — this one or anyone else’s — will get a preview build until it’s turned off from /admin/bulk-publish.'
        );
      }
    })
    .catch(() => {});

  // ------------------------------------------------------------------
  // Publish drafts, straight from the browser.
  //
  // Publishes into whatever branch this /admin is editing (read from
  // config.yml), so it works on a preview branch as well as on main, with
  // no server function and no extra secret. Everything chosen goes in as
  // ONE commit, so there is one build. That commit lists each draft's head
  // as a parent, which is what makes GitHub mark their PRs as merged.
  const GITHUB_API = 'https://api.github.com';

  async function github(token, path, method, body) {
    const res = await fetch(`${GITHUB_API}${path}`, {
      method: method || 'GET',
      cache: 'no-store',
      headers: { Accept: 'application/vnd.github+json', Authorization: `token ${token}` },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!res.ok) {
      const error = new Error(`GitHub said ${res.status} to ${method || 'GET'} ${path}`);
      error.status = res.status;
      throw error;
    }
    return res.status === 204 ? null : res.json();
  }

  // The repo and branch the editor is working on, from the `backend:` block.
  function parseBackend(yaml) {
    const block = /^backend:[ \t]*\r?\n((?:[ \t]+.*(?:\r?\n|$)|[ \t]*\r?\n)+)/m.exec(yaml);
    const read = (key) => {
      const line = block && new RegExp(`^[ \\t]+${key}:[ \\t]*['"]?([^'"\\s#]+)`, 'm').exec(block[1]);
      return line ? line[1] : null;
    };
    const repo = read('repo');
    return repo ? { repo, branch: read('branch') || 'master' } : null;
  }

  function draftStatus(pr) {
    const names = (pr.labels || []).map((label) => label.name);
    if (names.some((name) => name.endsWith('/pending_publish'))) return 'Ready';
    if (names.some((name) => name.endsWith('/pending_review'))) return 'In review';
    return 'Draft';
  }

  async function filesAt(token, repo, commitSha) {
    const tree = await github(token, `/repos/${repo}/git/trees/${commitSha}?recursive=1`);
    if (tree.truncated) throw new Error('This repository is too large to publish from here.');
    return new Map(tree.tree.filter((item) => item.type !== 'tree').map((item) => [item.path, item]));
  }

  const same = (a, b) => (a && a.sha) === (b && b.sha) && (a && a.mode) === (b && b.mode);

  // The open drafts waiting on this branch.
  async function listDrafts(token, repo, branch) {
    const pulls = [];
    for (let page = 1; ; page += 1) {
      const batch = await github(token, `/repos/${repo}/pulls?state=open&base=${encodeURIComponent(branch)}&per_page=100&page=${page}`);
      pulls.push(...batch);
      if (batch.length < 100) break;
    }
    // Only the editor's own drafts aimed at this branch. A fork can name its
    // branch cms/... too, so those are left out.
    return pulls
      .filter((pr) => pr.base.ref === branch && pr.head.ref.startsWith('cms/'))
      .filter((pr) => pr.head.repo && pr.head.repo.full_name === repo)
      .sort((a, b) => a.number - b.number)
      .map((pr) => ({
        number: pr.number,
        branch: pr.head.ref,
        sha: pr.head.sha,
        name: pr.head.ref.slice('cms/'.length).replace('/', ' / '),
        status: draftStatus(pr),
        changes: [],
        problem: null,
      }));
  }

  // Works out what publishing would do, without changing anything.
  async function planPublish(token, repo, branch) {
    const drafts = await listDrafts(token, repo, branch);

    const ref = await github(token, `/repos/${repo}/git/ref/heads/${branch}`);
    const baseSha = ref.object.sha;
    if (!drafts.length) return { repo, branch, baseSha, drafts };

    const baseFiles = await filesAt(token, repo, baseSha);
    for (const draft of drafts) {
      const compare = await github(token, `/repos/${repo}/compare/${baseSha}...${draft.sha}?per_page=1`);
      const startFiles = await filesAt(token, repo, compare.merge_base_commit.sha);
      const draftFiles = await filesAt(token, repo, draft.sha);
      for (const path of new Set([...startFiles.keys(), ...draftFiles.keys()])) {
        const before = startFiles.get(path);
        const after = draftFiles.get(path);
        const now = baseFiles.get(path);
        if (same(before, after) || same(now, after)) continue;
        if (!same(now, before)) {
          draft.problem = `${path} was changed on ${branch} after this draft was started`;
          break;
        }
        draft.changes.push(
          after
            ? { path, mode: after.mode, type: after.type, sha: after.sha }
            : { path, mode: before.mode, type: before.type, sha: null }
        );
      }
    }
    return { repo, branch, baseSha, drafts };
  }

  // Two chosen drafts may not set the same file to different things.
  function findClash(drafts) {
    const seen = new Map();
    for (const draft of drafts) {
      for (const change of draft.changes) {
        const other = seen.get(change.path);
        if (other && other.sha !== change.sha) {
          return `"${other.name}" and "${draft.name}" both change ${change.path}. Publish one, then the other from the editor.`;
        }
        seen.set(change.path, { sha: change.sha, name: draft.name });
      }
    }
    return null;
  }

  async function publishDrafts(token, plan, numbers, wait) {
    const { repo, branch, baseSha } = plan;
    const chosen = plan.drafts.filter((draft) => numbers.includes(draft.number) && !draft.problem);
    if (!chosen.length) throw new Error('Nothing was chosen.');
    const clash = findClash(chosen);
    if (clash) throw new Error(clash);

    const entries = new Map();
    chosen.forEach((draft) => draft.changes.forEach((change) => entries.set(change.path, change)));
    const base = await github(token, `/repos/${repo}/git/commits/${baseSha}`);
    const tree = entries.size
      ? (await github(token, `/repos/${repo}/git/trees`, 'POST', { base_tree: base.tree.sha, tree: [...entries.values()] })).sha
      : base.tree.sha;
    const commit = await github(token, `/repos/${repo}/git/commits`, 'POST', {
      message: `Publish ${chosen.length} change${chosen.length === 1 ? '' : 's'} from the CMS\n\n${chosen.map((d) => `- ${d.name} (#${d.number})`).join('\n')}`,
      tree,
      parents: [baseSha, ...chosen.map((draft) => draft.sha)],
    });
    try {
      // force:false, so if anything else landed meanwhile nothing is published.
      await github(token, `/repos/${repo}/git/refs/heads/${branch}`, 'PATCH', { sha: commit.sha, force: false });
    } catch (e) {
      if (e.status === 422) throw new Error(`Nothing was published: ${branch} changed while publishing, or it does not allow this. Try again.`);
      throw e;
    }

    // Tidy up. From here the publish has happened, so a failure only leaves
    // a branch behind.
    const leftover = [];
    for (const draft of chosen) {
      try {
        // Deleting before GitHub has noticed would show the PR as closed
        // rather than merged.
        let merged = false;
        for (let attempt = 0; attempt < 10 && !merged; attempt += 1) {
          merged = (await github(token, `/repos/${repo}/pulls/${draft.number}`)).merged;
          if (!merged) await wait(1000);
        }
        const head = await github(token, `/repos/${repo}/git/ref/heads/${draft.branch}`);
        // Saved again since: that newer work stays.
        if (!merged || head.object.sha !== draft.sha) leftover.push(draft.name);
        else await github(token, `/repos/${repo}/git/refs/heads/${draft.branch}`, 'DELETE');
      } catch (e) {
        if (e.status !== 404) leftover.push(draft.name);
      }
    }
    return { published: chosen.length, commit: commit.sha, leftover };
  }

  function editorToken() {
    try {
      return JSON.parse(localStorage.getItem('decap-cms-user')).token || null;
    } catch (e) {
      return null;
    }
  }

  async function readBackend() {
    return parseBackend(await (await fetch('/admin/config.yml', { cache: 'no-store' })).text());
  }

  // null means the number is not known (not logged in, or GitHub unreachable).
  function buttonLabel(count) {
    if (count === null) return 'Bulk Publish Drafts';
    if (count === 1) return 'Bulk Publish 1 Draft';
    return `Bulk Publish All ${count} Drafts`;
  }

  function element(tag, text, css) {
    const node = document.createElement(tag);
    if (text) node.textContent = text;
    if (css) node.style.cssText = css;
    return node;
  }

  const BUTTON_CSS = 'border:0;border-radius:4px;padding:6px 10px;font:600 12px -apple-system,sans-serif;cursor:pointer;';

  async function openPublishDialog() {
    if (document.getElementById('publish-dialog')) return;
    const shade = element('div', '', 'position:fixed;inset:0;z-index:10000;background:rgba(0,0,0,0.55);display:flex;align-items:center;justify-content:center;padding:16px;');
    shade.id = 'publish-dialog';
    const box = element('div', '', 'background:#fff;color:#1a1a1a;border-radius:8px;padding:20px;width:100%;max-width:460px;max-height:80vh;overflow:auto;font:14px -apple-system,sans-serif;display:flex;flex-direction:column;gap:12px;');
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-modal', 'true');
    box.setAttribute('aria-label', 'Publish drafts');
    const message = element('div', 'Looking for drafts…', 'white-space:pre-line;');
    const list = element('div', '', 'display:flex;flex-direction:column;gap:8px;');
    const buttons = element('div', '', 'display:flex;justify-content:flex-end;gap:8px;');
    const cancel = element('button', 'Cancel', `${BUTTON_CSS}background:#e6e6e6;color:#1a1a1a;`);
    cancel.type = 'button';
    cancel.onclick = () => shade.remove();
    buttons.appendChild(cancel);
    box.append(element('strong', 'Publish drafts', 'font-size:16px;'), message, list, buttons);
    shade.appendChild(box);
    document.body.appendChild(shade);

    try {
      const token = editorToken();
      if (!token) throw new Error('Log in to the editor first.');
      const backend = await readBackend();
      if (!backend) throw new Error('Could not read the repository from config.yml.');
      const plan = await planPublish(token, backend.repo, backend.branch);
      showCount(plan.drafts.length);
      if (!plan.drafts.length) {
        message.textContent = `There are no drafts waiting on ${plan.branch}.`;
        cancel.textContent = 'Close';
        return;
      }
      const target = plan.branch === 'main' || plan.branch === 'master' ? `${plan.branch} (the LIVE site)` : `${plan.branch} (preview, not the live site)`;
      message.textContent = `Ticked drafts will be published to ${target}, together, in one build.`;

      const publish = element('button', '', `${BUTTON_CSS}background:#c62828;color:#fff;`);
      publish.type = 'button';
      const boxes = [];
      const chosen = () => boxes.filter((input) => input.checked).map((input) => Number(input.value));
      const refresh = () => {
        publish.textContent = `Yes, publish ${chosen().length}`;
        publish.disabled = !chosen().length;
      };
      plan.drafts.forEach((draft) => {
        const row = element('label', '', 'display:flex;gap:8px;align-items:flex-start;');
        const input = element('input');
        input.type = 'checkbox';
        input.value = draft.number;
        input.checked = !draft.problem;
        input.disabled = !!draft.problem;
        input.onchange = refresh;
        boxes.push(input);
        const text = element('span', `${draft.name} · ${draft.status}`);
        if (draft.problem) text.appendChild(element('div', `Cannot publish from here: ${draft.problem}.`, 'color:#c62828;font-size:12px;'));
        row.append(input, text);
        list.appendChild(row);
      });
      refresh();
      buttons.appendChild(publish);

      publish.onclick = async () => {
        const numbers = chosen();
        publish.disabled = true;
        cancel.disabled = true;
        publish.textContent = 'Publishing…';
        try {
          const result = await publishDrafts(token, plan, numbers, (ms) => new Promise((done) => setTimeout(done, ms)));
          message.textContent = `✅ Published ${result.published} to ${plan.branch}. The new build takes 1-2 min.` +
            (result.leftover.length ? `\nThese draft branches were left in place: ${result.leftover.join(', ')}.` : '');
          list.textContent = '';
          publish.textContent = 'Reload editor';
          publish.disabled = false;
          publish.onclick = () => window.location.reload();
          cancel.textContent = 'Close';
          refreshCount();
        } catch (e) {
          message.textContent = `❌ ${e.message}`;
          publish.remove();
        }
        cancel.disabled = false;
      };
    } catch (e) {
      message.textContent = `❌ ${e.message}`;
      cancel.textContent = 'Close';
    }
  }

  // ------------------------------------------------------------------
  // Small, persistent panel, bottom-right: GitHub and Cloudflare health and
  // the publish button. Deliberately separate from showNotice()'s banners,
  // which are transient and about this admin's own builds. Both status pages
  // are public Statuspage APIs that allow browser requests: no secret needed.
  //
  // Cloudflare's overall indicator covers every data centre in the world, so
  // it reads "degraded" almost all the time. Only the services a Pages site
  // and its editor rely on are counted here.
  const CLOUDFLARE_GROUP = 'Cloudflare Sites and Services';
  const CLOUDFLARE_PARTS = ['Pages', 'Workers', 'CDN/Cache', 'Authoritative DNS', 'API', 'Dashboard'];
  const STATUS_CHECK_INTERVAL_MS = 15 * 60 * 1000;

  function statusIcon(indicator) {
    if (indicator === 'none') return '✅';
    if (indicator === 'minor') return '⚠️';
    if (indicator === 'major' || indicator === 'critical') return '❌';
    return '❔'; // unrecognized value — degrade visibly rather than guess
  }

  function githubHealth(data) {
    return { icon: statusIcon(data.status.indicator), text: data.status.description };
  }

  function cloudflareHealth(data) {
    const group = data.components.find((c) => c.group && c.name === CLOUDFLARE_GROUP);
    const parts = data.components.filter((c) => group && c.group_id === group.id && CLOUDFLARE_PARTS.includes(c.name));
    if (!parts.length) return { icon: '❔', text: 'Could not check' };
    const bad = parts.filter((c) => c.status !== 'operational');
    if (!bad.length) return { icon: '✅', text: 'What we use is operational' };
    return {
      icon: bad.some((c) => c.status === 'major_outage') ? '❌' : '⚠️',
      text: bad.map((c) => `${c.name} ${c.status.replace(/_/g, ' ')}`).join(', '),
    };
  }

  const STATUS_ENDPOINTS = [
    { label: 'GitHub', url: 'https://www.githubstatus.com/api/v2/status.json', read: githubHealth },
    { label: 'Cloudflare', url: 'https://www.cloudflarestatus.com/api/v2/components.json', read: cloudflareHealth },
  ];

  const widget = element('div', '',
    'position:fixed;bottom:12px;right:12px;z-index:9998;max-width:300px;' +
    'background:#1a1a1a;color:#fff;padding:10px 12px;border-radius:6px;' +
    'font:12px -apple-system,sans-serif;box-shadow:0 2px 8px rgba(0,0,0,0.3);' +
    'display:flex;flex-direction:column;gap:6px;');
  widget.id = 'service-status-widget';
  const rows = element('div', '', 'display:flex;flex-direction:column;gap:4px;');
  const publishButton = element('button', buttonLabel(null), `${BUTTON_CSS}background:#4fc3f7;color:#08222f;`);
  publishButton.type = 'button';
  publishButton.onclick = openPublishDialog;
  widget.append(element('strong', 'Cybertron Developer Mode', 'font-size:13px;letter-spacing:0.3px;'), rows, publishButton);

  function showCount(count) {
    publishButton.textContent = buttonLabel(count);
    publishButton.disabled = count === 0;
    publishButton.style.opacity = count === 0 ? '0.5' : '1';
    publishButton.style.cursor = count === 0 ? 'default' : 'pointer';
  }

  async function refreshCount() {
    try {
      const token = editorToken();
      const backend = token && (await readBackend());
      showCount(backend ? (await listDrafts(token, backend.repo, backend.branch)).length : null);
    } catch (e) {
      showCount(null);
    }
  }

  async function checkServiceStatus() {
    const results = await Promise.all(
      STATUS_ENDPOINTS.map(async ({ label, url, read }) => {
        try {
          const res = await fetch(url, { cache: 'no-store' });
          return { label, ...read(await res.json()) };
        } catch (e) {
          // A failed check is not a confirmed outage.
          return { label, icon: '❔', text: 'Could not check' };
        }
      })
    );
    rows.textContent = '';
    results.forEach(({ label, icon, text }) => {
      const row = element('div', `${icon} ${label}: ${text}`);
      row.title = `${label} status, checked ${timestamp()}`;
      rows.appendChild(row);
    });
  }

  window.CybertronPanel = { parseBackend, listDrafts, buttonLabel, planPublish, publishDrafts, cloudflareHealth };

  document.body.appendChild(widget);
  checkServiceStatus();
  setInterval(checkServiceStatus, STATUS_CHECK_INTERVAL_MS);

  // Logging in, saving, publishing and deleting all change the number, and
  // not all of them raise a CMS event, so it is also re-read every minute.
  refreshCount();
  setInterval(refreshCount, 60 * 1000);
  window.addEventListener?.('focus', refreshCount);
  window.CMS?.registerEventListener?.({ name: 'postSave', handler: () => { refreshCount(); } });
})();
