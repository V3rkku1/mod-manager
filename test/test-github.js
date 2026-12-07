// Sign in with GitHub (device flow): code shown, waits while pending, saves the token once approved. Offline (stubbed GitHub).
process.env.MM_GITHUB_CLIENT_ID = 'Iv1.test'
const assert = require('assert'), fs = require('fs'), os = require('os'), path = require('path')
let polls = 0, gets = 0
global.fetch = async (url, init = {}) => {
  const res = b => Response.json(b), body = init.body ? JSON.parse(init.body) : {}
  if (url === 'https://github.com/login/device/code') { assert.equal(body.client_id, 'Iv1.test'); assert.equal(body.scope, 'gist'); return res({ device_code: 'dev', user_code: 'ABCD-1234', verification_uri: 'https://github.com/login/device', interval: 0.01, expires_in: 60 }) }
  if (url === 'https://github.com/login/oauth/access_token') return res(++polls < 3 ? { error: 'authorization_pending' } : { access_token: 'gho_tok' })
  if (url === 'https://api.github.com/user' && init.headers.authorization === 'Bearer bad') return new Response('{}', { status: 401 })
  if (url === 'https://api.github.com/gists/g1') { gets++; return init.headers['if-none-match'] === '"v1"' ? new Response(null, { status: 304 }) : Response.json({ files: { 'mm-presence.json': { content: '{"t":5}' } }, owner: { login: 'pal' } }, { headers: { etag: '"v1"' } }) }
  if (url === 'https://api.github.com/users/pal/gists?per_page=100') return res([{ id: 'g1', files: { 'mm-presence.json': {} } }])
  if (url === 'https://api.github.com/user') return res({ login: init.headers.authorization === 'Bearer gho_tok' ? 'octo' : null })
  if (/api\.github\.com\/(users|gists)/.test(url)) return res([])
  throw new Error('offline: ' + url)
}
const core = require('../core')(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'gh')), 'p'))
;(async () => {
  assert.deepEqual(await core.githubStatus(), { signedIn: false, app: true })
  assert.deepEqual(await core.githubLogin(), { code: 'ABCD-1234', url: 'https://github.com/login/device' })
  assert.equal(await core.githubLoginFinish(), 'octo'); assert.equal(polls, 3, 'waited while pending')
  assert.equal(core.getSettings().githubToken, 'gho_tok')
  assert.deepEqual(await core.githubStatus(), { signedIn: true, login: 'octo', app: true })
  await core.githubLogout(); assert.equal(core.getSettings().githubToken, '')
  // Unchanged gist: 304 answers from the ETag cache (free against the rate limit).
  const social = require('../social')(() => 'gho_tok')
  assert.deepEqual(await social.presence('pal'), { t: 5 }); assert.deepEqual(await social.presence('pal'), { t: 5 }); assert.equal(gets, 2)
  // A revoked token is forgotten instead of failing every 30 s.
  await core.setSettings({ githubToken: 'bad' })
  await assert.rejects(core.friends(), /expired/); assert.equal(core.getSettings().githubToken, '')
  console.log('github sign-in ok')
})().catch(e => { console.error(e); process.exit(1) })
