const base = { moduleFileExtensions: ['js', 'json', 'ts'], transform: { '^.+\\.ts$': 'ts-jest' }, testEnvironment: 'node' };
module.exports = {
  projects: [
    { ...base, displayName: 'unit', rootDir: 'src', testRegex: '.*\\.spec\\.ts$' },
    {
      ...base,
      displayName: 'integration',
      rootDir: 'test',
      testRegex: '.*\\.int-spec\\.ts$',
      setupFiles: ['<rootDir>/setup-env.ts'],
      globalSetup: '<rootDir>/global-setup.ts',
    },
  ],
};
