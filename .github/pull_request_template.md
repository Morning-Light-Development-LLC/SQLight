## Summary

<!-- Describe what this pull request changes and why. -->

## Related Issue

<!-- Link related issue(s), e.g. Closes #123 -->

## Type of Change

- [ ] Bug fix (non-breaking change that fixes an issue)
- [ ] New feature (non-breaking change that adds functionality)
- [ ] Accessibility or VS Code theme improvement
- [ ] Security hardening or encryption fix
- [ ] Performance or large-database optimization
- [ ] Documentation update
- [ ] Refactoring / maintenance

## Verification & Testing

- [ ] `npm run typecheck` passes with zero errors
- [ ] `npm run build` succeeds cleanly
- [ ] `npm test` passes with all tests green
- [ ] Verified manually in VS Code Extension Development Host (`F5`)

<!-- Describe any new tests added or manual verification steps performed. -->

## Quality, Security & Accessibility Checklist

- [ ] No hardcoded colors introduced (uses `--vscode-*` theme variables only)
- [ ] Keyboard navigation and ARIA semantics preserved or improved
- [ ] Database queries use parameterized bindings and safe identifier quoting
- [ ] No encryption passphrases, raw keys, or sensitive data logged or stored in plaintext
- [ ] No whole-file database buffering in memory
- [ ] New source files include `SPDX-License-Identifier: AGPL-3.0-or-later`
- [ ] Documentation updated where applicable
