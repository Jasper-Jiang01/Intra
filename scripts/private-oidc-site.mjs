// Test-only loopback identity provider + private application. All state dies with the process.
import http from 'node:http';
import { once } from 'node:events';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { Provider } from 'oidc-provider';
import * as oidc from 'openid-client';

async function listen(server, hostname) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return 'http://' + hostname + ':' + server.address().port;
}

function cookie(req, key) {
  return req.headers.cookie?.split(/; */).find((part) => part.startsWith(key + '='))?.slice(key.length + 1);
}
function redirect(res, url, session) {
  res.setHeader('Cache-Control', 'no-store');
  if (session) res.setHeader('Set-Cookie', session + '; HttpOnly; SameSite=Lax; Path=/');
  res.writeHead(302, { Location: String(url) }).end();
}

export async function startPrivateSite() {
  const idp = http.createServer();
  const site = http.createServer();
  const close = () => {
    for (const server of [idp, site]) {
      server.closeAllConnections();
      server.close();
    }
  };
  try {
    const issuer = await listen(idp, '127.0.0.1');
    const origin = await listen(site, 'localhost');
    const clientId = 'intra-test-rp';
    const callback = origin + '/callback';
    const account = 'synthetic-employee';
    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const provider = new Provider(issuer, {
      clients: [{
        client_id: clientId, redirect_uris: [callback], grant_types: ['authorization_code'],
        response_types: ['code'], token_endpoint_auth_method: 'none',
      }],
      jwks: { keys: [privateKey.export({ format: 'jwk' })] },
      cookies: { keys: [randomUUID()] },
      features: { devInteractions: { enabled: false } },
      interactions: { url: (_ctx, interaction) => '/login/' + interaction.uid },
      findAccount: async (_ctx, id) => id === account
        ? { accountId: id, claims: async () => ({ sub: id }) } : undefined,
    });
    const handle = provider.callback();
    let logins = 0;
    let grants = 0;
    let allowLogin = false;
    const failed = (res) => { if (!res.headersSent) res.writeHead(500); res.end(); };
    idp.on('request', (req, res) => {
      if (!req.url.startsWith('/login/')) return handle(req, res);
      void (async () => {
        const { prompt, session, uid } = await provider.interactionDetails(req, res);
        if (req.url !== '/login/' + uid) return res.writeHead(400).end();
        if (prompt.name === 'login') {
          if (req.method !== 'POST' || !allowLogin || req.headers.origin !== issuer) {
            return res.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' }).end(
              '<title>Test SSO</title><form method="post"><button>Sign in as test employee</button></form>',
            );
          }
          allowLogin = false;
          logins++;
          return provider.interactionFinished(req, res, { login: { accountId: account } },
            { mergeWithLastSubmission: false });
        }
        if (prompt.name !== 'consent' || session?.accountId !== account) return res.writeHead(403).end();
        const grant = new provider.Grant({ accountId: account, clientId });
        grant.addOIDCScope('openid');
        await provider.interactionFinished(req, res, { consent: { grantId: await grant.save() } },
          { mergeWithLastSubmission: true });
      })().catch(() => failed(res));
    });
    const config = await oidc.discovery(new URL(issuer), clientId, {}, oidc.None(), {
      execute: [oidc.allowInsecureRequests, oidc.enableNonRepudiationChecks],
    });
    const sessions = new Set();
    const pending = new Map();
    const secretMarker = 'private-' + randomUUID();
    const path = '/cases/42';
    site.on('request', (req, res) => {
      void (async () => {
        const url = new URL(req.url, origin);
        if (url.origin !== origin || req.headers.host !== url.host) return res.writeHead(400).end();
        if (url.pathname === '/callback') {
          const flow = cookie(req, 'flow');
          const checks = pending.get(flow);
          pending.delete(flow);
          if (!checks) return res.writeHead(403).end();
          const tokens = await oidc.authorizationCodeGrant(config, url, checks);
          if (tokens.claims()?.sub !== account) return res.writeHead(403).end();
          const session = randomUUID();
          sessions.add(session);
          grants++;
          return redirect(res, path, 'employee=' + session);
        }
        if (url.pathname !== path) return res.writeHead(404).end();
        if (!sessions.has(cookie(req, 'employee'))) {
          const pkceCodeVerifier = oidc.randomPKCECodeVerifier();
          const expectedNonce = oidc.randomNonce();
          const expectedState = oidc.randomState();
          const flow = randomUUID();
          pending.set(flow, { pkceCodeVerifier, expectedNonce, expectedState, idTokenExpected: true });
          const login = oidc.buildAuthorizationUrl(config, {
            redirect_uri: callback, response_type: 'code', scope: 'openid',
            state: expectedState, nonce: expectedNonce, code_challenge_method: 'S256',
            code_challenge: await oidc.calculatePKCECodeChallenge(pkceCodeVerifier),
          });
          return redirect(res, login, 'flow=' + flow);
        }
        res.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' });
        res.end(`<title>Private case 42</title>
          <main data-intra-tenant="test-company" data-intra-record-id="case-42">
          <h1>Internal support case 42</h1>
          <p>Confidential synthetic case. ${secretMarker} Review the affected customer account and verify the release checklist.</p>
          <input aria-label="Draft"><button type="submit">Submit</button></main>`);
      })().catch(() => failed(res));
    });
    return {
      url: origin + path, login: issuer + '/login/', secretMarker, close,
      permitSyntheticLogin() { allowLogin = true; },
      expireApplicationSession() { sessions.clear(); },
      counters: () => ({ logins, grants }),
    };
  } catch (error) {
    close();
    throw error;
  }
}
