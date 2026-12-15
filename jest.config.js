/** Root Jest config: one project per area. Shared setup lives in tools/jest/. */
module.exports = {
  globalSetup: '<rootDir>/tools/jest/globalSetup.js',
  projects: ['<rootDir>/apps/mobile', '<rootDir>/packages', '<rootDir>/tools'],
};
