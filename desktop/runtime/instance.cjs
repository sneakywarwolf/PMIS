'use strict';
// Preloaded with `node --require`: every reply carries the token PMIS gave this service when it started it. The ports are
// fixed, so without it any program that took one first would be mistaken for the service, and be sent the sign-in.
const http = require('http');
const [header, token] = (process.env.PMIS_INSTANCE || '').split(':');
if (header && token) {
  const emit = http.Server.prototype.emit;
  http.Server.prototype.emit = function (event, req, res) {
    if (event === 'request') res.setHeader(header, token);
    return emit.apply(this, arguments);
  };
}
