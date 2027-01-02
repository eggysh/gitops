/**
 * Copyright (c) 2026 Eggy
 * @author Muhammad Rendra <https://github.com/mnrendra>
 * @license MIT
 */
// @eggy-ssot-synced: @eggysh/core
import {
  createHash,
  createPrivateKey,
  createPublicKey,
  sign as cryptoSign,
} from "node:crypto";
import { deflateSync } from "node:zlib";
import { ActionRuntimeError, validateEndpointUrl } from "./github.mjs";

const USER_AGENT = "eggy-gitops-tag-signer/1";
const MAX_SMART_HTTP_RESPONSE_BYTES = 4 * 1024 * 1024;
const PKCS8_ED25519_DER_PREFIX = Buffer.from("302e020100300506032b657004220420", "hex");
const OPENSSH_MAGIC = Buffer.from("openssh-key-v1\0", "ascii");
const REPO_NAME_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const COMMIT_SHA_RE = /^[0-9a-f]{40}$/i;
const TAG_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,127}$/;

function isValidSignerEmail(raw) {
  if (!raw || raw.length > 254) return false;
  const atIdx = raw.indexOf("@");
  if (atIdx <= 0 || atIdx !== raw.lastIndexOf("@") || atIdx === raw.length - 1) return false;
  const local = raw.slice(0, atIdx);
  const domain = raw.slice(atIdx + 1);
  if (/[\s<>]/.test(local) || /[\s<>]/.test(domain)) return false;
  const dotIdx = domain.indexOf(".");
  if (dotIdx <= 0 || domain.endsWith(".") || domain.includes("..")) return false;
  return true;
}

function sshWireString(value) {
  const buf = Buffer.isBuffer(value) ? value : Buffer.from(String(value), "utf8");
  const len = Buffer.alloc(4);
  len.writeUInt32BE(buf.length, 0);
  return Buffer.concat([len, buf]);
}

function readSshWireString(buf, offset) {
  if (offset + 4 > buf.length) {
    throw new ActionRuntimeError("Truncated OpenSSH private key structure.");
  }
  const len = buf.readUInt32BE(offset);
  const start = offset + 4;
  const end = start + len;
  if (end > buf.length) {
    throw new ActionRuntimeError("Invalid OpenSSH private key field length.");
  }
  return { value: buf.subarray(start, end), next: end };
}

const OPENSSH_PRIV_HEADER = ["-----BEGIN", "OPENSSH", "PRIVATE KEY-----"].join(" ");
const OPENSSH_PRIV_FOOTER = ["-----END", "OPENSSH", "PRIVATE KEY-----"].join(" ");
const PKCS8_PRIV_HEADER = ["-----BEGIN", "PRIVATE KEY-----"].join(" ");
const PEM_BEGIN_MARKER = "-----BEGIN ";

function parseOpensshEd25519PrivateKey(armored) {
  const startIdx = armored.indexOf(OPENSSH_PRIV_HEADER);
  const endIdx = armored.indexOf(OPENSSH_PRIV_FOOTER);
  if (startIdx < 0 || endIdx <= startIdx) {
    throw new ActionRuntimeError("Malformed OpenSSH Ed25519 private key armor.");
  }
  const b64 = armored
    .slice(startIdx + OPENSSH_PRIV_HEADER.length, endIdx)
    .replace(/\s+/g, "");
  const raw = Buffer.from(b64, "base64");
  if (raw.length < OPENSSH_MAGIC.length || !raw.subarray(0, OPENSSH_MAGIC.length).equals(OPENSSH_MAGIC)) {
    throw new ActionRuntimeError("Invalid OpenSSH Ed25519 private key header.");
  }
  let pos = OPENSSH_MAGIC.length;
  const cipher = readSshWireString(raw, pos);
  pos = cipher.next;
  const kdf = readSshWireString(raw, pos);
  pos = kdf.next;
  const kdfOptions = readSshWireString(raw, pos);
  pos = kdfOptions.next;
  if (cipher.value.toString("ascii") !== "none" || kdf.value.toString("ascii") !== "none") {
    throw new ActionRuntimeError("Encrypted OpenSSH private keys are not supported in CI action signing.");
  }
  if (pos + 4 > raw.length || raw.readUInt32BE(pos) !== 1) {
    throw new ActionRuntimeError("OpenSSH private key must contain exactly 1 Ed25519 key.");
  }
  pos += 4;
  const pubBlob = readSshWireString(raw, pos);
  pos = pubBlob.next;
  const privSection = readSshWireString(raw, pos).value;
  if (privSection.length < 8 || privSection.readUInt32BE(0) !== privSection.readUInt32BE(4)) {
    throw new ActionRuntimeError("OpenSSH private key checksum mismatch.");
  }
  let pPos = 8;
  const keyType = readSshWireString(privSection, pPos);
  pPos = keyType.next;
  if (keyType.value.toString("ascii") !== "ssh-ed25519") {
    throw new ActionRuntimeError("Unsupported OpenSSH signing key type; expected ssh-ed25519.");
  }
  const pubField = readSshWireString(privSection, pPos);
  pPos = pubField.next;
  const privField = readSshWireString(privSection, pPos);
  if (pubField.value.length !== 32 || privField.value.length !== 64) {
    throw new ActionRuntimeError("Invalid OpenSSH Ed25519 private key length.");
  }
  if (!privField.value.subarray(32, 64).equals(pubField.value)) {
    throw new ActionRuntimeError("OpenSSH Ed25519 private/public keypair mismatch.");
  }
  const seed = privField.value.subarray(0, 32);
  return createPrivateKey({
    key: Buffer.concat([PKCS8_ED25519_DER_PREFIX, seed]),
    format: "der",
    type: "pkcs8",
  });
}

export function parseEd25519SigningPrivateKey(rawInput, comment = "eggyshbot") {
  let normalized = String(rawInput ?? "").trim();
  if (!normalized) {
    throw new ActionRuntimeError("SSH signing private key is empty.");
  }
  normalized = normalized.replace(/\\n/g, "\n");
  if (!normalized.includes(PEM_BEGIN_MARKER)) {
    try {
      const decoded = Buffer.from(normalized.replace(/\s+/g, ""), "base64").toString("utf8").trim();
      if (decoded.includes(PEM_BEGIN_MARKER)) normalized = decoded;
    } catch {
      // Keep original string for fail-closed error
    }
  }
  let privateKey;
  try {
    if (normalized.includes(OPENSSH_PRIV_HEADER)) {
      privateKey = parseOpensshEd25519PrivateKey(normalized);
    } else if (normalized.includes(PKCS8_PRIV_HEADER)) {
      privateKey = createPrivateKey({ key: normalized, format: "pem", type: "pkcs8" });
    } else {
      throw new ActionRuntimeError("Signing key must be an Ed25519 PKCS#8 PEM or OpenSSH private key.");
    }
  } catch (err) {
    if (err instanceof ActionRuntimeError) throw err;
    throw new ActionRuntimeError("Failed to parse Ed25519 signing private key.");
  }
  if (privateKey.asymmetricKeyType !== "ed25519") {
    throw new ActionRuntimeError("Signing key must be Ed25519.");
  }
  const publicKey = createPublicKey(privateKey);
  const jwk = publicKey.export({ format: "jwk" });
  const rawPublicKey = Buffer.from(String(jwk.x || ""), "base64url");
  if (rawPublicKey.length !== 32) {
    throw new ActionRuntimeError("Failed to derive Ed25519 public key.");
  }
  const pubWire = Buffer.concat([sshWireString("ssh-ed25519"), sshWireString(rawPublicKey)]);
  const safeComment = String(comment || "eggyshbot").replace(/[\r\n\s]+/g, "").trim();
  return {
    privateKey,
    publicKey,
    rawPublicKey,
    opensshPublicKey: safeComment
      ? `ssh-ed25519 ${pubWire.toString("base64")} ${safeComment}`
      : `ssh-ed25519 ${pubWire.toString("base64")}`,
  };
}

export function resolveTagSignerConfig({ sshSigningKey = "", taggerName = "", taggerEmail = "", env = process.env } = {}) {
  const rawKey = String(sshSigningKey || env.EGGY_TAG_SIGNING_PRIVATE_KEY || "").trim();
  const rawEmail = String(taggerEmail || env.EGGY_TAG_SIGNER_EMAIL || "").trim();
  const rawName = String(taggerName || env.EGGY_TAG_SIGNER_NAME || "Eggy Bot").trim() || "Eggy Bot";
  if (!rawKey && !rawEmail) return null;
  if (!rawKey || !rawEmail) {
    throw new ActionRuntimeError("Both 'ssh-signing-key' and 'tagger-email' must be set together for direct SSH tag signing.");
  }
  const signerName = rawName.replace(/[\r\n<>]+/g, " ").trim();
  const signerEmail = rawEmail.replace(/[\r\n\s<>]+/g, "").trim();
  if (!signerName || !isValidSignerEmail(signerEmail)) {
    throw new ActionRuntimeError("Invalid tagger-name or tagger-email.");
  }
  return {
    ...parseEd25519SigningPrivateKey(rawKey, signerEmail),
    signerName,
    signerEmail,
  };
}

function buildGitPackSingleTagObject(signedTagContent) {
  const header = Buffer.alloc(12);
  header.write("PACK", 0, 4, "ascii");
  header.writeUInt32BE(2, 4);
  header.writeUInt32BE(1, 8);
  const OBJ_TAG = 4;
  let size = signedTagContent.length;
  const sizeBytes = [];
  let first = (OBJ_TAG << 4) | (size & 0x0f);
  size >>>= 4;
  if (size > 0) first |= 0x80;
  sizeBytes.push(first);
  while (size > 0) {
    let next = size & 0x7f;
    size >>>= 7;
    if (size > 0) next |= 0x80;
    sizeBytes.push(next);
  }
  const body = Buffer.concat([header, Buffer.from(sizeBytes), deflateSync(signedTagContent)]);
  const packSha1 = createHash("sha1").update(body).digest();
  return Buffer.concat([body, packSha1]);
}

export function buildSshSignedAnnotatedTagObject({ commitSha, tagName, message, signer, timestampSec }) {
  const cleanSha = String(commitSha ?? "").trim().toLowerCase();
  if (!COMMIT_SHA_RE.test(cleanSha)) {
    throw new ActionRuntimeError(`Invalid commit SHA for signed tag: '${cleanSha}'.`);
  }
  const cleanTag = String(tagName ?? "").trim();
  if (
    !TAG_NAME_RE.test(cleanTag) ||
    cleanTag.includes("..") ||
    cleanTag.endsWith("/") ||
    cleanTag.endsWith(".") ||
    cleanTag.endsWith(".lock")
  ) {
    throw new ActionRuntimeError(`Invalid Git tag name: '${cleanTag}'.`);
  }
  const ts =
    typeof timestampSec === "number" && Number.isFinite(timestampSec)
      ? Math.floor(timestampSec)
      : Math.floor(Date.now() / 1000);
  const cleanMsg =
    String(message ?? `Release ${cleanTag}`)
      .replace(/\r\n/g, "\n")
      .replace(/\r/g, "\n")
      .trimEnd() || `Release ${cleanTag}`;

  const tagPayload = Buffer.from(
    `object ${cleanSha}\n` +
      `type commit\n` +
      `tag ${cleanTag}\n` +
      `tagger ${signer.signerName} <${signer.signerEmail}> ${ts} +0000\n\n` +
      `${cleanMsg}\n`,
    "utf8"
  );
  const pubWire = Buffer.concat([sshWireString("ssh-ed25519"), sshWireString(signer.rawPublicKey)]);
  const msgHash = createHash("sha512").update(tagPayload).digest();
  const toSign = Buffer.concat([
    Buffer.from("SSHSIG", "ascii"),
    sshWireString("git"),
    sshWireString(Buffer.alloc(0)),
    sshWireString("sha512"),
    sshWireString(msgHash),
  ]);
  const rawSig = cryptoSign(null, toSign, signer.privateKey);
  const ver = Buffer.alloc(4);
  ver.writeUInt32BE(1, 0);
  const sshsigBlob = Buffer.concat([
    Buffer.from("SSHSIG", "ascii"),
    ver,
    sshWireString(pubWire),
    sshWireString("git"),
    sshWireString(Buffer.alloc(0)),
    sshWireString("sha512"),
    sshWireString(Buffer.concat([sshWireString("ssh-ed25519"), sshWireString(rawSig)])),
  ]);
  const wrapped = sshsigBlob.toString("base64").replace(/(.{1,70})/g, "$1\n").trim();
  const armoredSignature = `-----BEGIN SSH SIGNATURE-----\n${wrapped}\n-----END SSH SIGNATURE-----\n`;
  const tagContent = Buffer.concat([tagPayload, Buffer.from(armoredSignature, "utf8")]);
  const gitHeader = Buffer.from(`tag ${tagContent.length}\0`, "ascii");
  const tagObjectSha = createHash("sha1").update(gitHeader).update(tagContent).digest("hex");
  return {
    tagObjectSha,
    tagContent,
    packBuffer: buildGitPackSingleTagObject(tagContent),
    armoredSignature,
  };
}

function encodePktLine(payload) {
  const buf = Buffer.from(payload, "utf8");
  return Buffer.concat([Buffer.from((buf.length + 4).toString(16).padStart(4, "0"), "ascii"), buf]);
}

function parsePktLines(buf) {
  const out = [];
  let pos = 0;
  while (pos + 4 <= buf.length) {
    const lenStr = buf.subarray(pos, pos + 4).toString("ascii");
    if (!/^[0-9a-f]{4}$/i.test(lenStr)) break;
    const len = parseInt(lenStr, 16);
    pos += 4;
    if (len === 0 || len === 1 || len === 2) continue;
    if (len < 4 || pos + (len - 4) > buf.length) break;
    out.push(buf.subarray(pos, pos + len - 4));
    pos += len - 4;
  }
  return out;
}

async function readBoundedBuffer(res, maxBytes = MAX_SMART_HTTP_RESPONSE_BYTES) {
  if (!res.body) {
    const ab = await res.arrayBuffer();
    if (ab.byteLength > maxBytes) {
      throw new ActionRuntimeError(`Git Smart-HTTP response exceeded ${maxBytes} bytes limit.`);
    }
    return Buffer.from(ab);
  }
  const reader = res.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => {});
          throw new ActionRuntimeError(`Git Smart-HTTP response exceeded ${maxBytes} bytes limit.`);
        }
        chunks.push(value);
      }
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, total);
}

function extractReceivePackStatusLines(buf) {
  const outer = parsePktLines(buf);
  const lines = [];
  const sideband1 = [];
  for (const pkt of outer) {
    if (pkt.length === 0) continue;
    const ch = pkt[0];
    if (ch === 1) {
      sideband1.push(pkt.subarray(1));
    } else if (ch === 3) {
      const msg = pkt.subarray(1).toString("utf8").trim();
      if (msg) lines.push(`ERR ${msg}`);
    } else if (ch !== 2) {
      const line = pkt.toString("utf8").trim();
      if (line) lines.push(line);
    }
  }
  if (sideband1.length > 0) {
    for (const pkt of parsePktLines(Buffer.concat(sideband1))) {
      const line = pkt.toString("utf8").trim();
      if (line) lines.push(line);
    }
  }
  return lines;
}

export async function pushSignedAnnotatedTagViaSmartHttp({
  serverUrl = "https://github.com",
  trustedApiHost = "",
  repository,
  token,
  tagName,
  commitSha,
  message,
  signer,
  force = false,
  timeoutMs = 20_000,
  timestampSec,
}) {
  if (!REPO_NAME_RE.test(String(repository || ""))) {
    throw new ActionRuntimeError(`Invalid repository '${repository}'.`);
  }
  const baseServer = validateEndpointUrl("GITHUB_SERVER_URL", serverUrl, { trustedApiHost });
  const [owner, repo] = repository.split("/");
  const repoGitUrl = `${baseServer}/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}.git`;
  const basicAuth = `Basic ${Buffer.from(`x-access-token:${token}`, "utf8").toString("base64")}`;

  const built = buildSshSignedAnnotatedTagObject({
    commitSha,
    tagName,
    message,
    signer,
    timestampSec,
  });

  const targetRef = `refs/tags/${tagName}`;
  const zeroSha = "0".repeat(40);

  const refsRes = await fetch(`${repoGitUrl}/info/refs?service=git-receive-pack`, {
    method: "GET",
    redirect: "error",
    signal: AbortSignal.timeout(timeoutMs),
    headers: { Authorization: basicAuth, "User-Agent": USER_AGENT },
  });
  if (!refsRes.ok) {
    throw new ActionRuntimeError(
      `Failed to discover Git refs for '${repository}' (HTTP ${refsRes.status}).`
    );
  }
  const refsBuf = await readBoundedBuffer(refsRes);
  let oldSha = zeroSha;
  for (const pkt of parsePktLines(refsBuf)) {
    const line = pkt.toString("utf8").replace(/\0.*$/, "").trim();
    if (!line || line.startsWith("#")) continue;
    const sp = line.indexOf(" ");
    if (sp < 40) continue;
    const sha = line.slice(0, sp).trim();
    const ref = line.slice(sp + 1).trim();
    if (ref === targetRef && COMMIT_SHA_RE.test(sha)) {
      oldSha = sha.toLowerCase();
      break;
    }
  }
  if (oldSha !== zeroSha && !force) {
    throw new ActionRuntimeError(`Tag reference '${targetRef}' already exists on '${repository}'.`);
  }

  const cmdLine = `${oldSha} ${built.tagObjectSha} ${targetRef}\0 report-status agent=eggy/1.0\n`;
  const reqBody = Buffer.concat([
    encodePktLine(cmdLine),
    Buffer.from("0000", "ascii"),
    built.packBuffer,
  ]);
  const pushRes = await fetch(`${repoGitUrl}/git-receive-pack`, {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(timeoutMs),
    headers: {
      Authorization: basicAuth,
      "Content-Type": "application/x-git-receive-pack-request",
      Accept: "application/x-git-receive-pack-result",
      "User-Agent": USER_AGENT,
    },
    body: reqBody,
  });
  if (!pushRes.ok) {
    throw new ActionRuntimeError(
      `Git Smart-HTTP tag push failed for '${targetRef}' (HTTP ${pushRes.status}).`
    );
  }
  const statusLines = extractReceivePackStatusLines(await readBoundedBuffer(pushRes));
  const unpackLine = statusLines.find((l) => l.startsWith("unpack "));
  if (unpackLine && unpackLine !== "unpack ok") {
    throw new ActionRuntimeError(`Git Smart-HTTP unpack failed for '${targetRef}': ${unpackLine}`);
  }
  const ngLine = statusLines.find((l) => l.startsWith(`ng ${targetRef}`));
  if (ngLine) {
    throw new ActionRuntimeError(`GitHub rejected signed tag '${targetRef}': ${ngLine}`);
  }
  if (!statusLines.includes(`ok ${targetRef}`)) {
    throw new ActionRuntimeError(
      `Git Smart-HTTP did not confirm '${targetRef}' (${statusLines.join("; ") || "empty status"}).`
    );
  }
  return { tagSha: built.tagObjectSha, created: oldSha === zeroSha };
}
