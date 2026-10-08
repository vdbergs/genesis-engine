import { describe, it, expect } from 'vitest';
import { keywordPattern, matchesKeyword, RuleClassifier } from './classify.js';
import { testConfig } from '../config/test-config.js';
import type { RulesClassifierConfig } from '../config/types.js';

const defaultConfig: RulesClassifierConfig = {
  risk_keywords: ['auth', 'password', 'token', 'payment', 'billing', 'migration', 'delete', 'drop'],
  risk_labels: ['risk:auth', 'risk:payment', 'risk:migration', 'risk:delete'],
  small_keywords: ['typo', 'spelling', 'comment', 'docs', 'format', 'lint', 'rename'],
};

describe('RuleClassifier', () => {
  describe('risk detection by keywords', () => {
    const classifier = new RuleClassifier(defaultConfig);

    it('marks auth issues as risky', () => {
      const issue = {
        number: 1,
        title: 'Add auth to the API',
        body: 'We need to implement sign-in.',
        labels: [],
        state: 'open' as const,
      };
      const result = classifier.classify(issue);
      expect(result.risky).toBe(true);
      expect(result.reasons).toContain('found risk keyword: auth');
    });

    it('marks payment issues as risky', () => {
      const issue = {
        number: 2,
        title: 'Payment integration',
        body: 'Integrate Stripe billing.',
        labels: [],
        state: 'open' as const,
      };
      const result = classifier.classify(issue);
      expect(result.risky).toBe(true);
      expect(result.reasons.some((r) => r.includes('payment'))).toBe(true);
    });

    it('marks migration issues as risky', () => {
      const issue = {
        number: 3,
        title: 'Database migration',
        body: 'Run the migration script.',
        labels: [],
        state: 'open' as const,
      };
      const result = classifier.classify(issue);
      expect(result.risky).toBe(true);
      expect(result.reasons.some((r) => r.includes('migration'))).toBe(true);
    });

    it('marks issues with delete keywords as risky', () => {
      const issue = {
        number: 4,
        title: 'Remove deprecated API',
        body: 'Delete the old endpoints.',
        labels: [],
        state: 'open' as const,
      };
      const result = classifier.classify(issue);
      expect(result.risky).toBe(true);
      expect(result.reasons.some((r) => r.includes('delete'))).toBe(true);
    });

    it('marks issues with drop keyword as risky', () => {
      const issue = {
        number: 5,
        title: 'Drop legacy column',
        body: 'Remove the deprecated field.',
        labels: [],
        state: 'open' as const,
      };
      const result = classifier.classify(issue);
      expect(result.risky).toBe(true);
      expect(result.reasons.some((r) => r.includes('drop'))).toBe(true);
    });

    it('detects keywords case-insensitively', () => {
      const issue = {
        number: 6,
        title: 'AUTH FIXES',
        body: 'TOKEN EXPIRY',
        labels: [],
        state: 'open' as const,
      };
      const result = classifier.classify(issue);
      expect(result.risky).toBe(true);
    });

    it('does not mark safe issues as risky', () => {
      const issue = {
        number: 7,
        title: 'Add a button',
        body: 'Create a new UI component.',
        labels: [],
        state: 'open' as const,
      };
      const result = classifier.classify(issue);
      expect(result.risky).toBe(false);
    });
  });

  describe('risk detection by labels', () => {
    const classifier = new RuleClassifier(defaultConfig);

    it('marks issues with risk:auth label as risky', () => {
      const issue = {
        number: 8,
        title: 'Login flow',
        body: 'Implement login.',
        labels: ['risk:auth'],
        state: 'open' as const,
      };
      const result = classifier.classify(issue);
      expect(result.risky).toBe(true);
      expect(result.reasons.some((r) => r.includes('risk:auth'))).toBe(true);
    });

    it('marks issues with risk:payment label as risky', () => {
      const issue = {
        number: 9,
        title: 'Checkout',
        body: 'Implement checkout.',
        labels: ['risk:payment'],
        state: 'open' as const,
      };
      const result = classifier.classify(issue);
      expect(result.risky).toBe(true);
    });

    it('marks issues with risk:migration label as risky', () => {
      const issue = {
        number: 10,
        title: 'Schema change',
        body: 'Change the database.',
        labels: ['risk:migration'],
        state: 'open' as const,
      };
      const result = classifier.classify(issue);
      expect(result.risky).toBe(true);
    });

    it('marks issues with risk:delete label as risky', () => {
      const issue = {
        number: 11,
        title: 'Cleanup',
        body: 'Remove old code.',
        labels: ['risk:delete'],
        state: 'open' as const,
      };
      const result = classifier.classify(issue);
      expect(result.risky).toBe(true);
    });

    it('detects risk labels case-insensitively', () => {
      const issue = {
        number: 12,
        title: 'Auth',
        body: 'Login',
        labels: ['RISK:AUTH'],
        state: 'open' as const,
      };
      const result = classifier.classify(issue);
      expect(result.risky).toBe(true);
    });
  });

  describe('small size detection by keywords', () => {
    const classifier = new RuleClassifier(defaultConfig);

    it('marks typo issues as small', () => {
      const issue = {
        number: 13,
        title: 'Fix typo in README',
        body: 'Change "teh" to "the".',
        labels: [],
        state: 'open' as const,
      };
      const result = classifier.classify(issue);
      expect(result.size).toBe('small');
      expect(result.reasons.some((r) => r.includes('typo'))).toBe(true);
    });

    it('marks docs issues as small', () => {
      const issue = {
        number: 14,
        title: 'Update docs',
        body: 'Document the API.',
        labels: [],
        state: 'open' as const,
      };
      const result = classifier.classify(issue);
      expect(result.size).toBe('small');
      expect(result.reasons.some((r) => r.includes('docs'))).toBe(true);
    });

    it('marks comment issues as small', () => {
      const issue = {
        number: 15,
        title: 'Add comment',
        body: 'Clarify the logic.',
        labels: [],
        state: 'open' as const,
      };
      const result = classifier.classify(issue);
      expect(result.size).toBe('small');
    });

    it('marks lint issues as small', () => {
      const issue = {
        number: 16,
        title: 'Fix lint errors',
        body: 'Run eslint.',
        labels: [],
        state: 'open' as const,
      };
      const result = classifier.classify(issue);
      expect(result.size).toBe('small');
    });

    it('marks rename issues as small', () => {
      const issue = {
        number: 17,
        title: 'Rename function',
        body: 'Rename foo to bar.',
        labels: [],
        state: 'open' as const,
      };
      const result = classifier.classify(issue);
      expect(result.size).toBe('small');
    });

    it('detects small keywords case-insensitively', () => {
      const issue = {
        number: 18,
        title: 'TYPO FIX',
        body: 'LINT ERRORS',
        labels: [],
        state: 'open' as const,
      };
      const result = classifier.classify(issue);
      expect(result.size).toBe('small');
    });

    it('classifies normal issues as normal', () => {
      const issue = {
        number: 19,
        title: 'Implement new feature',
        body: 'Add user profiles.',
        labels: [],
        state: 'open' as const,
      };
      const result = classifier.classify(issue);
      expect(result.size).toBe('normal');
    });
  });

  describe('label overrides', () => {
    const classifier = new RuleClassifier(defaultConfig);

    it('size:small label overrides keywords', () => {
      const issue = {
        number: 20,
        title: 'Rewrite the core',
        body: 'Rewrite everything.',
        labels: ['size:small'],
        state: 'open' as const,
      };
      const result = classifier.classify(issue);
      expect(result.size).toBe('small');
      expect(result.reasons.some((r) => r.includes('size:small'))).toBe(true);
    });

    it('size:normal label overrides keywords', () => {
      const issue = {
        number: 21,
        title: 'Fix typo',
        body: 'Change teh to the.',
        labels: ['size:normal'],
        state: 'open' as const,
      };
      const result = classifier.classify(issue);
      expect(result.size).toBe('normal');
      expect(result.reasons.some((r) => r.includes('size:normal'))).toBe(true);
    });

    it('size:large label overrides keywords', () => {
      const issue = {
        number: 22,
        title: 'Fix typo',
        body: 'Change teh to the.',
        labels: ['size:large'],
        state: 'open' as const,
      };
      const result = classifier.classify(issue);
      expect(result.size).toBe('large');
      expect(result.reasons.some((r) => r.includes('size:large'))).toBe(true);
    });

    it('risk:* label overrides keywords', () => {
      const issue = {
        number: 23,
        title: 'Add a button',
        body: 'Create a new UI.',
        labels: ['risk:auth'],
        state: 'open' as const,
      };
      const result = classifier.classify(issue);
      expect(result.risky).toBe(true);
      expect(result.reasons.some((r) => r.includes('risk:auth'))).toBe(true);
    });

    it('uses first size label when multiple are present', () => {
      const issue = {
        number: 24,
        title: 'Typo',
        body: 'Fix',
        labels: ['size:large', 'size:small'],
        state: 'open' as const,
      };
      const result = classifier.classify(issue);
      expect(result.size).toBe('large');
    });
  });

  describe('combined risk and size', () => {
    const classifier = new RuleClassifier(defaultConfig);

    it('can be both risky and small', () => {
      const issue = {
        number: 25,
        title: 'Fix auth typo',
        body: 'Fix the authentication typo.',
        labels: [],
        state: 'open' as const,
      };
      const result = classifier.classify(issue);
      expect(result.risky).toBe(true);
      expect(result.size).toBe('small');
    });

    it('can be risky and normal', () => {
      const issue = {
        number: 26,
        title: 'Implement sign-in',
        body: 'Add auth to the app.',
        labels: [],
        state: 'open' as const,
      };
      const result = classifier.classify(issue);
      expect(result.risky).toBe(true);
      expect(result.size).toBe('normal');
    });

    it('provides reasons for all detections', () => {
      const issue = {
        number: 27,
        title: 'Fix typo in auth docs',
        body: 'Update authentication documentation.',
        labels: ['risk:auth'],
        state: 'open' as const,
      };
      const result = classifier.classify(issue);
      expect(result.reasons.length).toBeGreaterThan(0);
      expect(result.risky).toBe(true);
      expect(result.size).toBe('small');
    });
  });

  describe('custom config', () => {
    it('uses custom risk keywords', () => {
      const customConfig: RulesClassifierConfig = {
        risk_keywords: ['database', 'critical'],
        risk_labels: ['critical'],
        small_keywords: ['trivial'],
      };
      const classifier = new RuleClassifier(customConfig);
      const issue = {
        number: 28,
        title: 'Fix database',
        body: 'Database cleanup',
        labels: [],
        state: 'open' as const,
      };
      const result = classifier.classify(issue);
      expect(result.risky).toBe(true);
    });

    it('uses custom small keywords', () => {
      const customConfig: RulesClassifierConfig = {
        risk_keywords: ['critical'],
        risk_labels: ['critical'],
        small_keywords: ['trivial', 'nit'],
      };
      const classifier = new RuleClassifier(customConfig);
      const issue = {
        number: 29,
        title: 'Nit: spacing',
        body: 'Add spacing.',
        labels: [],
        state: 'open' as const,
      };
      const result = classifier.classify(issue);
      expect(result.size).toBe('small');
    });
  });

  describe('whole-word matching', () => {
    const classifier = new RuleClassifier(defaultConfig);
    const issue = (title: string, body = '') => ({ number: 40, title, body, labels: [], state: 'open' as const });

    it('does not match keywords inside other words', () => {
      expect(classifier.classify(issue('Show the author on each card', 'Use a dropdown')).risky).toBe(false);
      expect(classifier.classify(issue('Fix eslint config', 'Reformat nothing; informative docstring')).size).toBe('normal');
    });

    it('matches whole words case-insensitively, at punctuation and paths, and simple plurals', () => {
      expect(classifier.classify(issue('Touch src/AUTH/index.ts')).risky).toBe(true);
      expect(classifier.classify(issue('Hash passwords')).reasons).toContain('found risk keyword: password');
      expect(classifier.classify(issue('Fix typos.')).size).toBe('small');
    });

    it('matches phrases across any whitespace, but not their words alone', () => {
      expect(matchesKeyword('Run DROP\n  TABLE users', 'drop table')).toBe(true);
      expect(matchesKeyword('drop back to shadow', 'drop table')).toBe(false);
      expect(matchesKeyword('rotate the auth token', 'auth token')).toBe(true);
      expect(matchesKeyword('token savings', 'auth token')).toBe(false);
    });

    it('escapes regex characters in keywords', () => {
      expect(keywordPattern('c++').test('port to c++ now')).toBe(true);
      expect(keywordPattern('a.b').test('axb')).toBe(false);
    });
  });

  describe('shipped dispatcher keywords', () => {
    const rules = testConfig().dispatcher.rules!;
    const classifier = new RuleClassifier(rules);
    const issue = (title: string, body = '') => ({ number: 41, title, body, labels: [], state: 'open' as const });

    it.each([
      ['Report token savings on the dashboard', 'Show how many tokens Headroom saved.'],
      ['Laya: drop back to shadow when unsure', 'If the live gate fails, drop back to shadow mode.'],
      ['Remove the unused import in the board', 'Delete the dead helper too.'],
      ['Show the ticket author', 'Charge nothing; just show who wrote it.'],
    ])('does not flag "%s" as risky', (title, body) => {
      expect(classifier.classify(issue(title, body)).risky).toBe(false);
    });

    it.each([
      ['Rotate the auth token on login', ''],
      ['Add Stripe payments', ''],
      ['Database migration for the board', ''],
      ['Store API keys encrypted', ''],
      ['Add OAuth sign-in', ''],
    ])('still flags "%s" as risky', (title, body) => {
      expect(classifier.classify(issue(title, body)).risky).toBe(true);
    });

    it.each([
      ['Update the docs and add a retry to flights', ''],
      ['Format the date in the ticket header', ''],
      ['Add a comments panel to tickets', ''],
      ['Rename the board columns and migrate their state', ''],
    ])('does not mark "%s" as small', (title, body) => {
      expect(classifier.classify(issue(title, body)).size).toBe('normal');
    });

    it.each([['Fix a typo in the README', ''], ['Fix lint errors in src/board', ''], ['Docs only: explain flights', '']])(
      'marks "%s" as small',
      (title, body) => {
        expect(classifier.classify(issue(title, body)).size).toBe('small');
      },
    );
  });
});
