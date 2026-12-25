CREATE TABLE nightbot_request_nonces (
 nonce TEXT PRIMARY KEY,
 expires INTEGER NOT NULL
);
CREATE INDEX nightbot_request_expiry ON nightbot_request_nonces(expires);
