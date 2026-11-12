export const MAX_BODY_BYTES = 262_144; // 256 KB

export type DecodeResult =
  | { ok: true; value: unknown }
  | { ok: false; reason: "not_json" | "bad_base64" | "too_large" };

const BASE64_RE = /^[A-Za-z0-9+/]*={0,2}$/;

export function decodeBody(
  body: string | undefined,
  isBase64Encoded: boolean | undefined,
): DecodeResult {
  let text: string;

  if (isBase64Encoded === true) {
    const encoded = body ?? "";
    if (encoded.length % 4 !== 0 || !BASE64_RE.test(encoded)) {
      return { ok: false, reason: "bad_base64" };
    }
    const padding = encoded.endsWith("==") ? 2 : encoded.endsWith("=") ? 1 : 0;
    const decodedSize = (encoded.length / 4) * 3 - padding;
    if (decodedSize > MAX_BODY_BYTES) {
      return { ok: false, reason: "too_large" };
    }
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(
        Buffer.from(encoded, "base64"),
      );
    } catch {
      return { ok: false, reason: "not_json" };
    }
  } else {
    text = body ?? "";
    if (Buffer.byteLength(text, "utf8") > MAX_BODY_BYTES) {
      return { ok: false, reason: "too_large" };
    }
  }

  if (text.length === 0) {
    return { ok: false, reason: "not_json" };
  }

  try {
    return { ok: true, value: JSON.parse(text) as unknown };
  } catch {
    return { ok: false, reason: "not_json" };
  }
}
