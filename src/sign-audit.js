// src/sign-audit.js
// The source rule and checklist every "audit before I sign" prompt carries. No imports, so the startup
// bundle (component-base) and the lazy API tab (prompts) share it without a cycle.

export var V6_SOURCE_RULE = 'Verify contract source only against the Juicebox V6 repositories: https://github.com/Bananapus/version-6. Their names end in `-v6`. Same-named repositories without that suffix are older versions and do not match the deployed bytecode.';

export var SIGN_AUDIT_INTENT = 'Use what I have already told you about my goal. Never infer intent from the transaction or UI. Before sharing your findings, ask only about an unanswered choice that could change the verdict, in everyday language: what I wanted to do, for whom, or how much I meant to spend. Let me answer in my own words without suggesting answers from the payload or UI. Never ask me to identify or explain the execution route or other technical details. Wait for any needed answers, then compare my stated intent with the verified effects.';

export var SIGN_AUDIT_CHECKS = [
  'Determine the execution route (direct call, Relayr, Safe, or another route) from the wallet request, payload and verified onchain evidence. Distinguish the outer signature from nested calls. Identify missing evidence and mark unresolved details unverified.',
  'Decode each function and argument. Trace native value, token movements and recipients, and compare them with my stated intent.',
  'Check each ERC-20 approval amount and spender. Warn on unlimited approvals.',
  'Identify ownership transfers, operators and permission grants, including their recipients and scope. Flag unintended changes or spending.',
  'For cross-chain calls, verify the change on every intended chain and flag missing or extra chains.',
];
