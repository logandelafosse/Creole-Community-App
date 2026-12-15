/** All workspace packages share one Jest project. */
module.exports = {
  preset: 'jest-expo',
  displayName: 'packages',
  setupFilesAfterEnv: ['<rootDir>/../tools/jest/setup.js'],
  transformIgnorePatterns: require('../tools/jest/transform-ignore.js'),
  testMatch: [
    '<rootDir>/*/src/**/__tests__/**/*.test.{ts,tsx}',
    '<rootDir>/*/src/**/*.test.{ts,tsx}',
  ],
};
