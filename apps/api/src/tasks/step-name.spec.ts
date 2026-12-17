import { stepName } from './tasks.controller.js';

describe('team step names', () => {
  it('uses the first words of the goal', () => {
    expect(stepName('Design users and todos tables with migrations and models')).toBe('Design users and todos tables with…');
    expect(stepName('Write feature tests')).toBe('Write feature tests');
    expect(stepName('Review security. Then list fixes.')).toBe('Review security');
  });
});
