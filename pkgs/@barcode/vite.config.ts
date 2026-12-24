export default {
  test: {
    include: ["test/**/*.test.ts"],
    // The 9,281-code vector test takes about 4 s alone and more on a busy machine.
    testTimeout: 60_000,
  },
};
