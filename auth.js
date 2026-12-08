// Microsoft -> Xbox Live -> Minecraft login (device code flow). Needs an Azure app client ID approved for Minecraft APIs.
const MS = 'https://login.microsoftonline.com/consumers/oauth2/v2.0'
const XERR = {
  2148916233: 'This Microsoft account has no Xbox profile. Sign in once at minecraft.net, then try again.',
  2148916235: 'Xbox Live is not available in your country.',
  2148916236: 'This account needs adult verification on xbox.com.',
  2148916237: 'This account needs adult verification on xbox.com.',
  2148916238: 'Child account: an adult must add it to a Microsoft family first.',
}

// Common Azure app setup mistakes, in plain words (Microsoft's own text is long and has trace ids).
const AADERR = {
  700016: 'Microsoft can\'t find this app for personal accounts. In portal.azure.com open your app → Authentication → Supported account types and pick personal Microsoft accounts (or check the ID).',
  700038: "That client ID isn't right: copy the Application (client) ID from your app in portal.azure.com.",
  7000218: 'Turn on "Allow public client flows" in portal.azure.com: your app, Authentication, then Save.',
  9002331: 'The Azure app must be for "Personal Microsoft accounts only" (portal.azure.com: your app, Authentication / Supported account types).',
}
async function call(url, body, form) {
  const r = await fetch(url, {
    method: 'POST',
    headers: form ? {} : { 'content-type': 'application/json', accept: 'application/json' },
    body: form ? new URLSearchParams(body) : JSON.stringify(body),
  })
  const data = await r.json().catch(() => ({}))
  if (!r.ok) {
    const aad = (data.error_description || '').match(/AADSTS(\d+)/)?.[1]
    const e = new Error(XERR[data.XErr] || AADERR[aad] || (/Invalid app registration/i.test(data.errorMessage || '') && 'Mojang has not approved this client ID for Minecraft yet. Wait for their email, then try again.')
      || data.error_description?.split('\r\n')[0].replace(/ Trace ID:.*/, '') || data.errorMessage || `Login failed (HTTP ${r.status})`)
    e.code = data.error; e.status = r.status; throw e
  }
  return data
}

const SCOPE = 'XboxLive.signin offline_access'
// Sign-in window (authorization code + PKCE). The redirect URI must be added in Azure: Authentication → Mobile and desktop applications.
const REDIRECT = 'https://login.microsoftonline.com/common/oauth2/nativeclient'
module.exports = {
  REDIRECT,
  authUrl: (clientId, challenge) => `${MS}/authorize?` + new URLSearchParams({ client_id: clientId, response_type: 'code', redirect_uri: REDIRECT, scope: SCOPE,
    prompt: 'select_account', code_challenge: challenge, code_challenge_method: 'S256' }),
  codeToken: (clientId, code, verifier) => call(`${MS}/token`, { grant_type: 'authorization_code', client_id: clientId, code, redirect_uri: REDIRECT, code_verifier: verifier, scope: SCOPE }, true),
  deviceCode: clientId => call(`${MS}/devicecode`, { client_id: clientId, scope: SCOPE }, true),

  async waitForToken(clientId, { device_code, interval = 5, expires_in = 900 }, cancelled) {
    const end = Date.now() + expires_in * 1000
    while (Date.now() < end) {
      await new Promise(r => setTimeout(r, interval * 1000))
      if (cancelled?.()) throw new Error('Stopped')
      try { return await call(`${MS}/token`, { grant_type: 'urn:ietf:params:oauth:grant-type:device_code', client_id: clientId, device_code }, true) }
      catch (e) { if (e.code === 'slow_down') interval += 5; else if (e.status && e.code !== 'authorization_pending') throw e } // no status: network blip, keep polling
    }
    throw new Error('Login timed out')
  },

  refresh: (clientId, refresh_token) => call(`${MS}/token`, { grant_type: 'refresh_token', client_id: clientId, refresh_token, scope: SCOPE }, true),

  // Microsoft access token -> Minecraft session { token, expires, uuid, name, xuid }
  async minecraft(msToken, step) {
    step?.('Signing in to Xbox Live…')
    const xbl = await call('https://user.auth.xboxlive.com/user/authenticate', {
      Properties: { AuthMethod: 'RPS', SiteName: 'user.auth.xboxlive.com', RpsTicket: `d=${msToken}` }, RelyingParty: 'http://auth.xboxlive.com', TokenType: 'JWT' })
    const xsts = await call('https://xsts.auth.xboxlive.com/xsts/authorize', {
      Properties: { SandboxId: 'RETAIL', UserTokens: [xbl.Token] }, RelyingParty: 'rp://api.minecraftservices.com/', TokenType: 'JWT' })
    const uhs = xsts.DisplayClaims.xui[0].uhs
    step?.('Getting your Minecraft profile…')
    const mc = await call('https://api.minecraftservices.com/authentication/login_with_xbox', { identityToken: `XBL3.0 x=${uhs};${xsts.Token}` })
    const r = await fetch('https://api.minecraftservices.com/minecraft/profile', { headers: { authorization: `Bearer ${mc.access_token}` } })
    if (r.status === 404) throw new Error("This account doesn't own Minecraft: Java Edition")
    if (!r.ok) throw new Error(`Minecraft profile failed (HTTP ${r.status})`)
    const profile = await r.json()
    return { token: mc.access_token, expires: Date.now() + mc.expires_in * 1000, uuid: profile.id, name: profile.name, skin: profile.skins?.[0]?.url, xuid: xsts.DisplayClaims.xui[0].xid }
  },
}
