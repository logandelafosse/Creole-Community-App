// Jest's results in a file, with only what fix-proof.mjs reads. Jest's own --json stops with
// "circular structure" when a failed test compared a rendered screen.
const fs = require('node:fs');

module.exports = class {
  onRunComplete(_, { testResults }) {
    const results = testResults.map((suite) => ({
      file: suite.testFilePath,
      message: suite.testExecError?.message ?? suite.failureMessage ?? '',
      tests: suite.testResults.map(({ fullName, status, failureMessages }) => ({
        fullName,
        status,
        failureMessages,
      })),
    }));
    fs.writeFileSync(process.env.FIX_PROOF_OUT, JSON.stringify(results));
  }
};
