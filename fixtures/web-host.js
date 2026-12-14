import assert from 'node:assert/strict';

// Stand in for RC1's webServer: reject before dispatch or pass a trusted Peer.
export function authenticated(route, identify = req => req.headers.cookie) {
  assert.equal(route.auth, 'required');
  return (req, res) => {
    const kind = identify(req);
    if (kind === 'owner' || kind === 'guest') return route.handler(req, res, { principal: { kind } });
    res.writeHead(kind === 'denied' ? 403 : 401, { 'Cache-Control': 'no-store' });
    res.end();
  };
}
