import baseConfig from '../../eslint.config.mjs';

export default [
  ...baseConfig,
  {
    // Unit `run` methods conform to the SDK's async interface
    // (must return Promise<Output>), but many transforms are purely
    // synchronous and have no `await`. That is intentional and correct,
    // so disable require-await for the units module.
    files: ['src/units.ts'],
    rules: {
      '@typescript-eslint/require-await': 'off',
    },
  },
];
