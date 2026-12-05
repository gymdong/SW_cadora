import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { ConfigApproval } from './ConfigApproval';

it('shows the workspace, version, repository and commands before approval without applying', () => {
  const apply = vi.fn();
  const markup = renderToStaticMarkup(createElement(ConfigApproval, {
    workspaceName: 'Team', version: 4,
    changes: [{ id: 'r', path: 'repo', requiresApproval: true }, { id: 's', path: 'scripts', requiresApproval: true }],
    target: { repo: { url: 'https://example.com/repo', baseBranch: 'main' }, scripts: [{ id: 'dev', name: 'Dev', command: 'npm run dev', autoStart: true, requiresApproval: true }], pinnedTabs: [], materials: [], services: [], aiRules: null, secrets: [], watch: { extraIgnore: [] } },
    apply,
  }));
  expect(markup).toContain('Team');
  expect(markup).toContain('버전 4');
  expect(markup).toContain('https://example.com/repo');
  expect(markup).toContain('npm run dev');
  expect(markup).not.toContain('checked');
  expect(apply).not.toHaveBeenCalled();
});
