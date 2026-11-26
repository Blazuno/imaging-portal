// HTTPS certificates for the Milton Eye Care Portal, made with Node's built-in
// crypto (no OpenSSL or other tools needed).
//
// On first start this creates a small private certificate authority (CA) for
// the clinic, then a server certificate signed by it. Each clinic computer
// trusts the CA once (see README); after that every browser shows the padlock.
//
// The CA is restricted (X.509 name constraints) to local names only: localhost,
// this computer's name and private network addresses. Even if its key leaked,
// it could not be used to impersonate real websites.
//
// Files (in data/tls/, never committed):
//   ca.crt      the certificate each computer installs
//   ca.key      the CA's private key (keep private; only needed to renew)
//   server.crt  the portal's certificate (renewed automatically)
//   server.key  the portal's private key

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const TLS_DIR = path.join(__dirname, 'data', 'tls');
const FILES = {
  caCert: path.join(TLS_DIR, 'ca.crt'),
  caKey: path.join(TLS_DIR, 'ca.key'),
  cert: path.join(TLS_DIR, 'server.crt'),
  key: path.join(TLS_DIR, 'server.key'),
};

// Keep these names as they are: certificates are matched to the CA by name,
// so renaming the CA would make every computer reinstall it.
const CA_YEARS = 10;
const SERVER_DAYS = 397;
const RENEW_WITHIN_DAYS = 30;

// ---------------------------------------------------------------------------
// Minimal DER (ASN.1) encoder: just what an X.509 certificate needs
// ---------------------------------------------------------------------------
function len(n) {
  if (n < 0x80) return Buffer.from([n]);
  const bytes = [];
  for (let v = n; v > 0; v = Math.floor(v / 256)) bytes.unshift(v & 0xff);
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}
const tlv = (tag, body) => Buffer.concat([Buffer.from([tag]), len(body.length), body]);
const seq = (...items) => tlv(0x30, Buffer.concat(items));
const set = (...items) => tlv(0x31, Buffer.concat(items));
const explicit = (n, body) => tlv(0xa0 + n, body);
const bool = (v) => tlv(0x01, Buffer.from([v ? 0xff : 0x00]));
const octets = (buf) => tlv(0x04, buf);
const bits = (buf, unused = 0) => tlv(0x03, Buffer.concat([Buffer.from([unused]), buf]));
const utf8 = (s) => tlv(0x0c, Buffer.from(s, 'utf8'));

function int(value) {
  let buf = Buffer.isBuffer(value) ? value : Buffer.from([value]);
  if (buf[0] & 0x80) buf = Buffer.concat([Buffer.from([0]), buf]); // keep it positive
  return tlv(0x02, buf);
}

function oid(dotted) {
  const parts = dotted.split('.').map(Number);
  const out = [40 * parts[0] + parts[1]];
  for (const p of parts.slice(2)) {
    const chunk = [];
    let v = p;
    do { chunk.unshift(v & 0x7f); v = Math.floor(v / 128); } while (v > 0);
    for (let i = 0; i < chunk.length - 1; i++) chunk[i] |= 0x80;
    out.push(...chunk);
  }
  return tlv(0x06, Buffer.from(out));
}

function time(date) {
  const p = (n) => String(n).padStart(2, '0');
  const y = date.getUTCFullYear();
  const body = `${p(date.getUTCMonth() + 1)}${p(date.getUTCDate())}${p(date.getUTCHours())}${p(date.getUTCMinutes())}${p(date.getUTCSeconds())}Z`;
  return y < 2050 ? tlv(0x17, Buffer.from(`${String(y).slice(2)}${body}`)) : tlv(0x18, Buffer.from(`${y}${body}`));
}

const OID = {
  ecdsaSha256: '1.2.840.10045.4.3.2',
  commonName: '2.5.4.3',
  organization: '2.5.4.10',
  basicConstraints: '2.5.29.19',
  keyUsage: '2.5.29.15',
  extKeyUsage: '2.5.29.37',
  serverAuth: '1.3.6.1.5.5.7.3.1',
  subjectAltName: '2.5.29.17',
  subjectKeyId: '2.5.29.14',
  authorityKeyId: '2.5.29.35',
  nameConstraints: '2.5.29.30',
};

const name = (cn) => seq(
  set(seq(oid(OID.organization), utf8('Milton Eye Care'))),
  set(seq(oid(OID.commonName), utf8(cn))),
);
const extension = (id, critical, value) => seq(oid(id), ...(critical ? [bool(true)] : []), octets(value));

// GeneralName encodings
const dnsName = (host) => tlv(0x82, Buffer.from(host, 'ascii'));
const ipBytes = (ip) => Buffer.from(ip.split('.').map(Number));
const ipName = (ip) => tlv(0x87, ipBytes(ip));
const ipRange = (ip, mask) => tlv(0x87, Buffer.concat([ipBytes(ip), ipBytes(mask)]));

function keyId(publicKey) {
  const spki = publicKey.export({ type: 'spki', format: 'der' });
  return crypto.createHash('sha1').update(spki).digest();
}

function issue({ subjectCn, issuerCn, publicKey, signingKey, issuerPublicKey, days, extensions }) {
  const now = Date.now();
  const tbs = seq(
    explicit(0, int(2)), // X.509 v3
    int(crypto.randomBytes(16)),
    seq(oid(OID.ecdsaSha256)),
    name(issuerCn),
    seq(time(new Date(now - 5 * 60 * 1000)), time(new Date(now + days * 86400 * 1000))),
    name(subjectCn),
    publicKey.export({ type: 'spki', format: 'der' }),
    explicit(3, seq(
      ...extensions,
      extension(OID.subjectKeyId, false, octets(keyId(publicKey))),
      extension(OID.authorityKeyId, false, seq(tlv(0x80, keyId(issuerPublicKey)))),
    )),
  );
  const signature = crypto.sign('sha256', tbs, signingKey); // DER-encoded ECDSA signature
  const der = seq(tbs, seq(oid(OID.ecdsaSha256)), bits(signature));
  return `-----BEGIN CERTIFICATE-----\n${der.toString('base64').match(/.{1,64}/g).join('\n')}\n-----END CERTIFICATE-----\n`;
}

// ---------------------------------------------------------------------------
// Which names/addresses the certificate must cover
// ---------------------------------------------------------------------------
const PRIVATE_RANGES = [
  ['127.0.0.0', '255.0.0.0'],
  ['10.0.0.0', '255.0.0.0'],
  ['172.16.0.0', '255.240.0.0'],
  ['192.168.0.0', '255.255.0.0'],
];

function inRange(ip, [base, mask]) {
  const a = ipBytes(ip);
  const b = ipBytes(base);
  const m = ipBytes(mask);
  return a.every((byte, i) => (byte & m[i]) === (b[i] & m[i]));
}

function currentHosts() {
  const host = os.hostname().toLowerCase().replace(/[^a-z0-9.-]/g, '');
  const names = new Set(['localhost', host, `${host}.local`].filter(Boolean));
  const ips = new Set(['127.0.0.1']);
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list || []) {
      if (a.family === 'IPv4' || a.family === 4) ips.add(a.address);
    }
  }
  for (const extra of String(process.env.TLS_HOSTS || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean)) {
    if (/^\d+\.\d+\.\d+\.\d+$/.test(extra)) ips.add(extra);
    else names.add(extra);
  }
  // Only private addresses can be covered (that's all the CA may vouch for).
  return { names: [...names], ips: [...ips].filter((ip) => PRIVATE_RANGES.some((r) => inRange(ip, r))) };
}

// ---------------------------------------------------------------------------
// Create / renew
// ---------------------------------------------------------------------------
function writePrivate(file, data) {
  fs.writeFileSync(file, data, { mode: 0o600 });
}

function createCa(names) {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const permitted = [...names.map(dnsName), ...PRIVATE_RANGES.map(([ip, mask]) => ipRange(ip, mask))];
  const cert = issue({
    subjectCn: 'MEC Imaging Portal Local CA',
    issuerCn: 'MEC Imaging Portal Local CA',
    publicKey,
    signingKey: privateKey,
    issuerPublicKey: publicKey,
    days: CA_YEARS * 365,
    extensions: [
      extension(OID.basicConstraints, true, seq(bool(true), int(0))),
      extension(OID.keyUsage, true, bits(Buffer.from([0x06]), 1)), // keyCertSign, cRLSign
      extension(OID.nameConstraints, true, seq(tlv(0xa0, Buffer.concat(permitted.map((g) => seq(g)))))),
    ],
  });
  fs.writeFileSync(FILES.caCert, cert);
  writePrivate(FILES.caKey, privateKey.export({ type: 'pkcs8', format: 'pem' }));
}

/** Names the CA is allowed to vouch for (from its name constraints). */
function caPermits(caCertPem, host) {
  const ca = new crypto.X509Certificate(caCertPem);
  return ca.raw.includes(Buffer.concat([Buffer.from([0x82, host.length]), Buffer.from(host, 'ascii')]));
}

function createServerCert(hosts) {
  const caKey = crypto.createPrivateKey(fs.readFileSync(FILES.caKey));
  const caPem = fs.readFileSync(FILES.caCert, 'utf8');
  const caPublic = new crypto.X509Certificate(caPem).publicKey;
  const names = hosts.names.filter((n) => caPermits(caPem, n));
  const skipped = hosts.names.filter((n) => !names.includes(n));

  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const cert = issue({
    subjectCn: 'MEC Imaging Portal',
    issuerCn: 'MEC Imaging Portal Local CA',
    publicKey,
    signingKey: caKey,
    issuerPublicKey: caPublic,
    days: SERVER_DAYS,
    extensions: [
      extension(OID.basicConstraints, true, seq()),
      extension(OID.keyUsage, true, bits(Buffer.from([0x80]), 7)), // digitalSignature
      extension(OID.extKeyUsage, false, seq(oid(OID.serverAuth))),
      extension(OID.subjectAltName, false, seq(...names.map(dnsName), ...hosts.ips.map(ipName))),
    ],
  });
  fs.writeFileSync(FILES.cert, cert);
  writePrivate(FILES.key, privateKey.export({ type: 'pkcs8', format: 'pem' }));
  return skipped;
}

/** Why the server certificate needs replacing, or null if it's fine. */
function renewalReason(hosts) {
  if (!fs.existsSync(FILES.cert) || !fs.existsSync(FILES.key)) return 'no certificate yet';
  const cert = new crypto.X509Certificate(fs.readFileSync(FILES.cert));
  if (new Date(cert.validTo).getTime() - Date.now() < RENEW_WITHIN_DAYS * 86400 * 1000) return 'expiring soon';
  const caPem = fs.readFileSync(FILES.caCert, 'utf8');
  for (const n of hosts.names) if (caPermits(caPem, n) && !cert.checkHost(n)) return `new name ${n}`;
  for (const ip of hosts.ips) if (!cert.checkIP(ip)) return `new address ${ip}`;
  return null;
}

/**
 * Makes sure the CA and a current server certificate exist.
 * Returns { key, cert, caCertPath, caFingerprint, created, renewed, hosts, skipped }.
 */
function ensureCertificates() {
  fs.mkdirSync(TLS_DIR, { recursive: true, mode: 0o700 });
  const hosts = currentHosts();
  let created = false;
  if (!fs.existsSync(FILES.caCert) || !fs.existsSync(FILES.caKey)) {
    createCa(hosts.names);
    created = true;
  }
  const reason = renewalReason(hosts);
  const skipped = reason ? createServerCert(hosts) : [];
  const ca = new crypto.X509Certificate(fs.readFileSync(FILES.caCert));
  return {
    key: fs.readFileSync(FILES.key),
    cert: fs.readFileSync(FILES.cert),
    caCertPath: FILES.caCert,
    caFingerprint: ca.fingerprint256,
    // What Windows shows as the certificate's "Thumbprint" (SHA-1).
    caThumbprint: ca.fingerprint.replace(/:/g, '').match(/.{1,4}/g).join(' '),
    created,
    renewed: reason,
    hosts,
    skipped,
  };
}

module.exports = { ensureCertificates, FILES };
