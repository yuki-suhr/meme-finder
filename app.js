// Meme Finder: describe a meme, get GIFs/images from GIPHY, KLIPY and Reddit.
// Optional Claude step turns a description into the meme's real name + good search queries.
const $ = s => document.querySelector(s);
const LS = localStorage;
const keys = () => ({ giphy: LS.mf_giphy || '', klipy: LS.mf_klipy || '', claude: LS.mf_claude || '' });
const CLAUDE_MODEL = 'claude-haiku-5-5';
const PER = 24;

let state = null; // {desc, queries, page, items, seenSnapshot, ids}

// ---------- "seen" memory: pushes repeat popular memes down ----------
const seen = new Set(JSON.parse(LS.mf_seen || '[]'));
function saveSeen() { LS.mf_seen = JSON.stringify([...seen].slice(-5000)); }

// ---------- settings ----------
$('#settingsBtn').onclick = () => {
  const k = keys(); $('#kGiphy').value = k.giphy; $('#kKlipy').value = k.klipy; $('#kClaude').value = k.claude;
  $('#settings').showModal();
};
$('#saveKeys').onclick = () => {
  LS.mf_giphy = $('#kGiphy').value.trim(); LS.mf_klipy = $('#kKlipy').value.trim(); LS.mf_claude = $('#kClaude').value.trim();
  toast('Keys saved');
};
$('#clearSeen').onclick = () => { seen.clear(); saveSeen(); toast('Seen list cleared'); };
['hideSeen', 'useAI', 'tiktok'].forEach(id => {
  if (LS['mf_' + id] !== undefined) $('#' + id).checked = LS['mf_' + id] === '1';
  $('#' + id).onchange = e => LS['mf_' + id] = e.target.checked ? '1' : '0';
});
if (!keys().giphy && !keys().klipy) setTimeout(() => $('#settingsBtn').click(), 400);

function toast(t) { const el = $('#toast'); el.textContent = t; el.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(() => el.hidden = true, 1600); }
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// ---------- Claude ----------
async function claude(prompt, maxTokens = 800) {
  const r = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': keys().claude,
      'anthropic-version': '2023-06-01',
      'anthropic-dangerous-direct-browser-access': 'true'
    },
    body: JSON.stringify({ model: CLAUDE_MODEL, max_tokens: maxTokens, messages: [{ role: 'user', content: prompt }] })
  });
  if (!r.ok) throw new Error('Claude ' + r.status + ': ' + (await r.text()).slice(0, 200));
  const j = await r.json();
  const text = j.content.map(c => c.text || '').join('');
  const m = text.match(/\{[\s\S]*\}/);
  return JSON.parse(m ? m[0] : text);
}

async function interpret(desc) {
  return claude(`You are a meme expert. A user describes a meme, reaction GIF or meme image they are trying to find:
"""${desc}"""
Identify which specific, well-known meme(s), show, scene, person or character it most likely is. Then write short search queries (2-5 words each) that GIF/meme search engines would match: use the meme's real name, character names, show name, and key visual words. Avoid generic words like "funny".
Reply with ONLY JSON:
{"guesses":[{"name":"meme or scene name","why":"max 12 words"}],"queries":["q1","q2","q3","q4","q5"]}
Give 1-3 guesses (best first) and 4-6 queries (most specific first).`);
}

async function rerank(desc, items) {
  const list = items.slice(0, 90).map((it, i) => `${i}: ${it.title || '(no title)'}`).join('\n');
  const res = await claude(`User is looking for this meme: """${desc}"""
Here are search results (index: title). Score how likely each one IS the meme described (0 = unrelated, 3 = exact match). Titles may be vague; use your meme knowledge.
${list}
Reply with ONLY JSON: {"scores":{"0":2,"1":0,...}} covering every index.`, 1500);
  return res.scores || {};
}

// ---------- sources ----------
function pick(obj, exts) { // find first URL with one of the extensions inside a nested object
  let found = null;
  (function walk(o) {
    if (found || !o || typeof o !== 'object') return;
    for (const k in o) {
      const v = o[k];
      if (typeof v === 'string' && /^https?:/.test(v) && exts.some(e => v.split('?')[0].endsWith(e))) { found = v; return; }
      walk(v);
    }
  })(obj);
  return found;
}

async function giphy(q, page) {
  const k = keys().giphy; if (!k) return [];
  const u = `https://api.giphy.com/v1/gifs/${q === TREND ? 'trending' : 'search'}?api_key=${encodeURIComponent(k)}&q=${encodeURIComponent(q)}&limit=${PER}&offset=${page * PER}&rating=r&lang=en`;
  const j = await (await fetch(u)).json();
  return (j.data || []).map(g => ({
    id: 'giphy:' + g.id, src: 'giphy', title: g.title, page: g.url,
    thumb: g.images?.fixed_width?.webp || g.images?.fixed_width?.url,
    full: g.images?.original?.url
  }));
}

async function klipy(q, page) {
  const k = keys().klipy; if (!k) return [];
  const u = `https://api.klipy.com/api/v1/${encodeURIComponent(k)}/gifs/${q === TREND ? 'trending' : 'search'}?q=${encodeURIComponent(q)}&per_page=${PER}&page=${page + 1}&customer_id=memefinder&locale=en`;
  const j = await (await fetch(u)).json();
  const arr = j?.data?.data || [];
  return arr.map(g => {
    const f = g.file || g.files || g;
    return {
      id: 'klipy:' + (g.id || g.slug), src: 'klipy', title: g.title || g.slug?.replace(/-/g, ' '),
      page: g.slug ? `https://klipy.com/gifs/${g.slug}` : null,
      thumb: pick(f.sm || f.md || f, ['.webp', '.gif']) || pick(f, ['.gif', '.webp']),
      full: pick(f.hd || f.md || f, ['.gif']) || pick(f, ['.gif', '.webp'])
    };
  }).filter(x => x.thumb);
}

async function reddit(q, page) {
  if (page > 0 || q === TREND) return [];
  const u = `https://www.reddit.com/search.json?q=${encodeURIComponent(q + ' meme')}&limit=50&raw_json=1&include_over_18=0`;
  const j = await (await fetch(u)).json();
  return (j?.data?.children || []).map(c => c.data).filter(p => {
    const url = p.url_overridden_by_dest || p.url || '';
    return /\.(gif|jpe?g|png|webp)$/i.test(url.split('?')[0]) || p.preview?.images?.length;
  }).map(p => {
    const url = p.url_overridden_by_dest || p.url;
    const pv = p.preview?.images?.[0];
    const isImg = /\.(gif|jpe?g|png|webp)$/i.test(url.split('?')[0]);
    return {
      id: 'reddit:' + p.id, src: 'reddit', title: p.title, page: 'https://www.reddit.com' + p.permalink,
      thumb: pv?.variants?.gif?.resolutions?.slice(-2)[0]?.url || pv?.resolutions?.slice(-2)[0]?.url || url,
      full: pv?.variants?.gif?.source?.url || (isImg ? url : pv?.source?.url)
    };
  }).filter(x => x.thumb && !/^(self|default|nsfw)$/.test(x.thumb));
}

const SOURCES = { giphy, klipy, reddit };
const TREND = '__trending__';
$('#trendBtn').onclick = () => {
  state = { desc: 'trending', queries: $('#tiktok').checked ? [TREND, 'tiktok trend', 'tiktok meme', 'tiktok dance'] : [TREND], page: 0, items: [], ids: new Set(), seenSnapshot: new Set(seen) };
  $('#grid').innerHTML = ''; $('#ai').hidden = true; $('#moreWrap').hidden = true; $('#fallback').hidden = true;
  fetchPage();
};

// ---------- search flow ----------
const STOP = new Set('a an the w with and of in on at to his her their its is are was like some kind that this guy meme gif memes where who really very looking for find one dressed wearing wears has having'.split(' '));
const ALIAS = { patrick: 'patrick star spongebob', spongebob: 'spongebob squarepants', squidward: 'squidward spongebob', krabs: 'mr krabs spongebob', plankton: 'plankton spongebob', sandy: 'sandy cheeks spongebob', shrek: 'shrek', pepe: 'pepe the frog', doge: 'doge', kermit: 'kermit the frog' };
function localQueries(desc) {
  const words = desc.toLowerCase().replace(/[^a-z0-9' ]/g, ' ').split(/\s+/).filter(w => w.length > 1 && !STOP.has(w));
  const qs = [words.slice(0, 6).join(' ')];
  // known character -> full name + each other word (e.g. "patrick star spongebob boots")
  words.forEach(w => { if (ALIAS[w]) { const rest = words.filter(x => x !== w); qs.push(ALIAS[w] + ' ' + rest.join(' ')); rest.forEach(r => qs.push(ALIAS[w].split(' ').slice(0, 2).join(' ') + ' ' + r)); } });
  // pairs of words for variety
  for (let i = 0; i < words.length; i++) for (let j = i + 1; j < words.length; j++) qs.push(words[i] + ' ' + words[j]);
  qs.push(words.slice(0, 3).join(' ') + ' meme');
  return [...new Set(qs.map(q => q.trim()).filter(Boolean))].slice(0, 8);
}

$('#searchForm').onsubmit = async e => {
  e.preventDefault();
  const desc = $('#q').value.trim(); if (!desc) return;
  state = { desc, queries: [], page: 0, items: [], ids: new Set(), seenSnapshot: new Set(seen) };
  $('#grid').innerHTML = ''; $('#ai').hidden = true; $('#moreWrap').hidden = true;

  const useAI = $('#useAI').checked && keys().claude;
  if (useAI) {
    status('🧠 Figuring out which meme you mean…');
    try {
      const r = await interpret(desc);
      state.queries = (r.queries || []).slice(0, 6);
      showAI(r);
    } catch (err) { status('AI step failed (' + err.message + '). Using plain keywords.'); }
  }
  if (!state.queries.length) state.queries = localQueries(desc);
  if ($('#tiktok').checked) state.queries = [...state.queries.slice(0, 3).map(q => q + ' tiktok'), ...state.queries].slice(0, 8);
  renderFallback();
  await fetchPage();
};

function showAI(r) {
  const el = $('#ai'); el.hidden = false;
  el.innerHTML = '<b>Probably:</b> ' + (r.guesses || []).map(g => `${esc(g.name)} <span class="small">(${esc(g.why)})</span>`).join(' · ') +
    '<br><span class="small">Searching:</span> ' + state.queries.map(q => `<span class="chip" data-q="${esc(q)}">${esc(q)}</span>`).join('');
  el.querySelectorAll('.chip').forEach(c => c.onclick = () => { $('#q').value = c.dataset.q; $('#useAI').checked = false; $('#searchForm').requestSubmit(); $('#useAI').checked = LS.mf_useAI !== '0'; });
}

async function fetchPage() {
  const st = state; const page = st.page;
  status(`Searching ${st.queries.length} queries across GIPHY, KLIPY, Reddit…`);
  const jobs = [];
  st.queries.forEach((q, qi) => Object.entries(SOURCES).forEach(([name, fn]) =>
    jobs.push(fn(q, page).then(items => items.map((it, i) => ({ ...it, rank: qi * 3 + i / PER + (name === 'reddit' ? 0.5 : 0) }))).catch(err => { console.warn(name, err); return []; }))));
  const results = (await Promise.all(jobs)).flat();
  if (st !== state) return;
  let fresh = results.filter(it => !st.ids.has(it.id) && st.ids.add(it.id));
  // dedupe identical media URLs
  const urls = new Set(st.items.map(i => i.full)); fresh = fresh.filter(it => !urls.has(it.full) && urls.add(it.full));
  fresh.sort((a, b) => a.rank - b.rank);

  if ($('#useAI').checked && keys().claude && fresh.length) {
    status(`Found ${fresh.length}. 🧠 Ranking best matches…`);
    try {
      const sc = await rerank(st.desc, fresh);
      fresh.forEach((it, i) => it.score = +(sc[i] ?? 1));
      fresh.sort((a, b) => (b.score - a.score) || (a.rank - b.rank));
    } catch (err) { console.warn(err); }
  }
  if ($('#hideSeen').checked) fresh.sort((a, b) => st.seenSnapshot.has(a.id) - st.seenSnapshot.has(b.id));
  if (st !== state) return;

  st.items.push(...fresh);
  fresh.forEach(render);
  fresh.forEach(it => seen.add(it.id)); saveSeen();
  const k = keys();
  status(st.items.length ? `${st.items.length} results. Click a meme to copy its link.` :
    (!k.giphy && !k.klipy ? 'No results. Add a GIPHY or KLIPY key (⚙️ Keys) for GIF results.' : 'No results. Try different words, or the links below.'));
  $('#moreWrap').hidden = !fresh.length;
}
$('#more').onclick = () => { state.page++; fetchPage(); };

function render(it) {
  const d = document.createElement('div');
  d.className = 'card' + (state.seenSnapshot.has(it.id) ? ' seen' : '');
  d.innerHTML = `<img loading="lazy" src="${esc(it.thumb)}" alt="${esc(it.title)}" referrerpolicy="no-referrer">
    <div class="acts">${it.page ? `<a href="${esc(it.page)}" target="_blank">Open</a>` : ''}<a href="${esc(it.full || it.thumb)}" target="_blank" download>Full</a></div>
    <div class="meta"><span title="${esc(it.title)}">${esc(it.title || '')}</span><span class="badge b-${it.src}">${it.src}</span></div>`;
  d.onclick = e => { if (e.target.closest('a')) return; navigator.clipboard.writeText(it.full || it.thumb).then(() => toast('Link copied')); };
  d.querySelector('img').onerror = () => d.remove();
  $('#grid').appendChild(d);
}

function renderFallback() {
  const q = encodeURIComponent(state.queries[0] || state.desc);
  const el = $('#fallback'); el.hidden = false;
  el.innerHTML = `Also try: <a target="_blank" href="https://knowyourmeme.com/search?q=${q}">Know Your Meme</a>
    <a target="_blank" href="https://imgflip.com/memesearch?q=${q}">Imgflip</a>
    <a target="_blank" href="https://www.tiktok.com/search?q=${q}">TikTok</a>
    <a target="_blank" href="https://tenor.com/search/${q}-gifs">Tenor</a>
    <a target="_blank" href="https://www.google.com/search?tbm=isch&q=${q}">Google Images</a>
    <a target="_blank" href="https://www.reddit.com/search/?q=${q}">Reddit</a>`;
}
function status(t) { $('#status').textContent = t; }
