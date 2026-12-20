// Runs the unmodified content script as a page script against a loopback fixture.
// No Inflearn account, installed extension, or external media is used.
const {spawn} = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const root = fs.realpathSync(__dirname);
const tempRoot = fs.realpathSync(os.tmpdir());
const defaultChrome = {
  win32: path.join(process.env.ProgramFiles || 'C:/Program Files', 'Google/Chrome/Application/chrome.exe'),
  darwin: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  linux: 'google-chrome',
};
const chrome = process.env.CHROME_PATH || defaultChrome[process.platform];
if (!chrome) throw new Error('Set CHROME_PATH to the Chrome executable.');
const fixture = fs.readFileSync(path.join(root, 'navigation.html'));
const source = fs.readFileSync(path.join(root, '../inflearn-auto-next/auto-next.js'));
const manifest = require('../inflearn-auto-next/manifest.json');
const matches = manifest.content_scripts[0].matches;
for (const host of ['www.inflearn.com', 'inflearn.com', 'biz.inflearn.com']) {
  for (const path of ['course', 'courses']) {
    assert.ok(matches.includes(`https://${host}/${path}/lecture*`));
  }
}
assert.equal(matches.length, 6);
assert.equal(manifest.version, '1.4.0');
assert.deepEqual(manifest.content_scripts[0].js, ['auto-next.js']);
// Provide the read-only manifest accessor normally available to a content script.
const testScript = Buffer.concat([
  Buffer.from(`window.chrome.runtime = {getManifest: () => (${JSON.stringify(manifest)})};\n`),
  source,
]);
// One second of silent PCM for a real HTMLMediaElement ended event.
const clip = Buffer.alloc(44 + 16000);
clip.write('RIFF', 0); clip.writeUInt32LE(clip.length - 8, 4);
clip.write('WAVEfmt ', 8); clip.writeUInt32LE(16, 16);
clip.writeUInt16LE(1, 20); clip.writeUInt16LE(1, 22); clip.writeUInt32LE(8000, 24);
clip.writeUInt32LE(16000, 28); clip.writeUInt16LE(2, 32); clip.writeUInt16LE(16, 34);
clip.write('data', 36); clip.writeUInt32LE(clip.length - 44, 40);

async function run(width) {
  const profile = fs.mkdtempSync(path.join(tempRoot, 'inflearn-autoplay-test-'));
  const holds = new Set();
  let result;
  const server = http.createServer((req, res) => {
    const route = new URL(req.url, 'http://localhost').pathname;
    if (route === '/hold') { if (result) res.end(); else holds.add(res); return; }
    if (route === '/result' && req.method === 'POST') {
      if (req.headers.origin !== 'http://127.0.0.1:' + server.address().port) {
        res.writeHead(403).end();
        return;
      }
      let body = '';
      req.on('data', bytes => {
        if (body.length + bytes.length > 16384) req.destroy();
        else body += bytes;
      });
      req.on('end', () => {
        try { result = JSON.parse(body); }
        catch { res.writeHead(400).end(); return; }
        res.end('ok');
        for (const pending of holds) pending.end();
        holds.clear();
      });
      return;
    }
    const file = {
      '/courses/lecture':['text/html; charset=utf-8', fixture],
      '/auto-next.js':['text/javascript; charset=utf-8', testScript],
      '/silence.wav':['audio/wav', clip],
    }[route];
    if (!file) { res.writeHead(404).end(); return; }
    res.writeHead(200, {'Content-Type':file[0], 'Content-Length':file[1].length}).end(file[1]);
  });
  await new Promise((resolve,reject) => server.once('error',reject).listen(0,'127.0.0.1',resolve));
  const url = 'http://127.0.0.1:' + server.address().port + '/courses/lecture?courseId=demo&type=LECTURE&unitId=1';
  const browser = spawn(chrome, ['--headless','--dump-dom','--no-first-run','--disable-sync','--disable-background-networking',
    '--disable-component-update','--user-data-dir=' + profile,'--window-size=' + width + ',850',url],
    {windowsHide:true,stdio:['ignore','ignore','pipe']});
  let errors = '';
  browser.stderr.on('data', bytes => { errors = (errors + bytes).slice(-1200); });
  const timeout = setTimeout(() => browser.kill(), 120000);
  try {
    await new Promise((resolve,reject) => { browser.once('error',reject); browser.once('close',resolve); });
    if (!result) throw Error('No test result received. ' + errors);
    console.log(JSON.stringify(result));
    assert.equal(result.ok, true, result.error);
    assert.equal(result.width <= 740, width <= 740, 'viewport mismatch');
  } finally {
    clearTimeout(timeout);
    server.closeAllConnections();
    server.close();
    const actual = fs.realpathSync(profile);
    if (path.dirname(actual) === tempRoot && path.basename(actual).startsWith('inflearn-autoplay-test-')) {
      fs.rmSync(actual,{recursive:true,force:true,maxRetries:5,retryDelay:200});
    }
  }
}
Promise.allSettled([run(450),run(1440)]).then(results => {
  for (const result of results) {
    if (result.status === 'rejected') { console.error(result.reason); process.exitCode=1; }
  }
});
