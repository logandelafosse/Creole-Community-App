module.exports = {
  preset: 'jest-expo',
  displayName: 'mobile',
  setupFilesAfterEnv: ['<rootDir>/../../tools/jest/setup.js', '<rootDir>/jest.setup.js'],
  transformIgnorePatterns: require('../../tools/jest/transform-ignore.js'),
  moduleNameMapper: {
    '^@/(.*)$': '<rootDir>/src/$1',
    '\\.css$': '<rootDir>/../../tools/jest/style-stub.js',
  },
};
