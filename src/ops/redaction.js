const SECRET_PATTERNS = [
  /302e020100300506032b6570[0-9a-fA-F]+/g,
  /0x[0-9a-fA-F]{64}/g,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[^-]+-----END [A-Z ]*PRIVATE KEY-----/g,
  /[0-9a-fA-F]{96}/g,
];

export function redactSecrets(input) {
  let output = typeof input === "string" ? input : JSON.stringify(input);
  for (const pattern of SECRET_PATTERNS) {
    output = output.replace(pattern, "[REDACTED]");
  }
  return output;
}

const PRIVATE_FIELDS = [
  "private_key",
  "privateKey",
  "secret",
  "password",
  "mnemonic",
  "seed_phrase",
  "api_key",
  "apiKey",
];

export function filterPrivateFields(value) {
  if (Array.isArray(value)) return value.map(filterPrivateFields);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [
        key,
        PRIVATE_FIELDS.some((field) =>
          key.toLowerCase().includes(field.toLowerCase()),
        )
          ? "[REDACTED]"
          : filterPrivateFields(entry),
      ]),
    );
  }
  return value;
}
