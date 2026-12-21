// OpenSSL-backed interop tests spawn processes; give them room.
export default { test: { include: ["test/**/*.test.ts"], testTimeout: 60_000 } };
