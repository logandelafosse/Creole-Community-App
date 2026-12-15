module.exports = {
  preset: 'jest-expo',
  displayName: 'mobile',
  setupFilesAfterEnv: ['<rootDir>/../../tools/jest/setup.js'],
  transformIgnorePatterns: require('../../tools/jest/transform-ignore.js'),
};
