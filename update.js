const vm = require('vm');

const TARGET_URL = 'https://lotto.arclink.com.tw/Lottonocheck_m.do?type=9';
const PILIO_URL = 'https://www.pilio.idv.tw/lto539/list.asp';

const TARGETS = [
  { owner: '88l88',  repo: 'S', path: 'S.js', hasD: true,  tokenEnv: 'GH_TOKEN_88L88' },
  { owner: '88ll88', repo: 'S', path: 'S.js', hasD: false, tokenEnv: 'GH_TOKEN_88LL88' },
  { owner: '8lll8',  repo: 'S', path: 'S.js', hasD: false, tokenEnv: 'GH_TOKEN_8LLL8' },
];

function getToken(tokenEnv) {
  return process.env[tokenEnv] || process.env.GH_TOKEN || '';
}

async function getNday() {
  const res = await fetch(PILIO_URL, {
    cache: 'no-store',
    headers: { 'User-Agent': 'Mozilla/5.0' },
  });
  if (!res.ok) return '';
  const text = await res.text();
  const m = text.match(/Tday\s*=\s*new\s+Date\s*\(\s*["'](\d{4})\/(\d{1,2})\/(\d{1,2})/);
  if (!m) return '';
  return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
}

async function fetchLatest539() {
  const res = await fetch(TARGET_URL, {
    cache: 'no-store',
    headers: { 'User-Agent': 'Mozilla/5.0' },
  });
  if (!res.ok) throw new Error(`抓取開獎頁失敗: HTTP ${res.status}`);

  const html = new TextDecoder('big5').decode(await res.arrayBuffer());
  const m = html.match(
    /<td[^>]*>\s*\d{6}\s*<\/td>\s*<td[^>]*>\s*(\d{4}-\d{2}-\d{2})\s*<\/td>\s*<td[^>]*>\s*(\d{1,2})\s*<\/td>\s*<td[^>]*>\s*(\d{1,2})\s*<\/td>\s*<td[^>]*>\s*(\d{1,2})\s*<\/td>\s*<td[^>]*>\s*(\d{1,2})\s*<\/td>\s*<td[^>]*>\s*(\d{1,2})\s*<\/td>/i
  );
  if (!m) return null;

  const balls = [m[2], m[3], m[4], m[5], m[6]].map((n) => String(Number(n)).padStart(2, '0'));
  if (balls.some((b) => b === 'NaN' || Number(b) < 1 || Number(b) > 39)) {
    throw new Error(`開獎號碼異常: ${balls.join(',')}`);
  }
  return { date: m[1], balls };
}

function evalSjs(code) {
  const sandbox = {};
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox, { timeout: 5000 });
  return {
    D: typeof sandbox.D === 'string' ? sandbox.D : '',
    S: Array.isArray(sandbox.S) ? sandbox.S : [],
  };
}

function formatSjs(nextD, rows, hasD) {
  const lines = rows.map(([date, nums]) => {
    const arrStr = nums.slice(0, 5).map((n) => `'${String(Number(n)).padStart(2, '0')}'`).join(',');
    return `['${date}',[${arrStr}]],`;
  });
  const head = hasD ? `var D = '${nextD}';\n` : '';
  return `${head}var S = [\n${lines.join('\n')}\n];\n`;
}

function buildUpdatedContent(oldContent, latest, nday, hasD) {
  const { D: oldD, S: oldS } = evalSjs(oldContent);
  const rows = oldS.map((row) => [row[0], Array.isArray(row[1]) ? row[1].slice(0, 5) : []]);
  let changed = false;

  if (latest) {
    const exists = rows.some((row) => row[0] === latest.date);
    if (!exists) {
      rows.unshift([latest.date, latest.balls]);
      changed = true;
    }
  }

  const nextD = hasD && nday ? nday : oldD;
  if (hasD && nday && nday !== oldD) {
    changed = true;
  }

  if (!changed) return null;
  return formatSjs(nextD, rows, hasD);
}

async function syncTarget(target, latest, nday) {
  const token = getToken(target.tokenEnv);
  if (!token) {
    return `${target.owner}/${target.repo}: 缺少 Token (${target.tokenEnv} / GH_TOKEN)，跳過`;
  }

  const url = `https://api.github.com/repos/${target.owner}/${target.repo}/contents/${target.path}`;
  const headers = {
    Authorization: `Bearer ${token}`,
    Accept: 'application/vnd.github+json',
    'User-Agent': 's-js-updater',
  };

  const getRes = await fetch(url, { headers, cache: 'no-store' });
  const data = await getRes.json();
  if (!getRes.ok || !data.content) {
    throw new Error(`${target.owner}/${target.repo} 讀取失敗 (HTTP ${getRes.status}): ${data.message || '無 content'}`);
  }

  const oldContent = Buffer.from(data.content, 'base64').toString('utf8');
  const newContent = buildUpdatedContent(oldContent, latest, nday, target.hasD);
  if (!newContent) {
    return `${target.owner}/${target.repo}: 無需更新，跳過`;
  }

  const putRes = await fetch(url, {
    method: 'PUT',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      message: `update S.js ${latest ? latest.date : nday}`,
      content: Buffer.from(newContent, 'utf8').toString('base64'),
      sha: data.sha,
    }),
  });

  if (!putRes.ok) {
    const errBody = await putRes.json().catch(() => ({}));
    throw new Error(`${target.owner}/${target.repo} 寫入失敗 (HTTP ${putRes.status}): ${errBody.message || ''}`);
  }

  return `${target.owner}/${target.repo}: 已更新`;
}

async function main() {
  const [latest, nday] = await Promise.all([fetchLatest539(), getNday()]);
  console.log(`latest=${latest ? `${latest.date} [${latest.balls.join(',')}]` : '無資料'}, nday=${nday || '(空值)'}`);

  if (!latest && !nday) return;

  const results = await Promise.all(TARGETS.map((t) => syncTarget(t, latest, nday)));
  console.log(results.join('\n'));
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
