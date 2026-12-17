import { buildStepMessage } from './workflow-engine.js';

describe('workflow step messages', () => {
  const step = { name: 'Review', instruction: 'Review the code.' };

  it('gives the first step the task and its job only', () => {
    const msg = buildStepMessage('Build a login page', [], step, 0, 3);
    expect(msg).toContain('## Overall task\nBuild a login page');
    expect(msg).not.toContain('Work done so far');
    expect(msg).toContain('step 1 of 3: Review');
    expect(msg).toContain('the next specialist continues');
  });

  it('passes earlier work in order and tells the last step to deliver the final result', () => {
    const prev = [
      { name: 'Plan', agentName: 'Project Manager', output: 'PLAN-TEXT' },
      { name: 'Build', agentName: 'Full-Stack Developer', output: 'CODE-TEXT' },
    ];
    const msg = buildStepMessage('Task', prev, step, 2, 3);
    expect(msg.indexOf('### Step 1: Plan (Project Manager)\nPLAN-TEXT')).toBeLessThan(msg.indexOf('### Step 2: Build (Full-Stack Developer)\nCODE-TEXT'));
    expect(msg).toContain('You are the final step');
  });

  it('trims long earlier work so the message stays within token limits', () => {
    const prev = Array.from({ length: 5 }, (_, i) => ({ name: `S${i}`, agentName: 'A', output: 'x'.repeat(10_000) }));
    const msg = buildStepMessage('Task', prev, step, 5, 6);
    expect(msg.length).toBeLessThan(20_000);
    expect(msg).toContain('[trimmed]');
  });
});
