// Original, instruction-only skills shipped with Orchestaff. Catalog metadata stays
// separate from the instructions that enter the installation review.
const starter = [
  ['code-review', 'Code Review', 'Development', 'Review a change for bugs, regressions and missing coverage.', 'pull request PR code audit', [
    'Read the requested change and its surrounding code. Identify the intended behavior and relevant invariants.',
    'Check edge cases, error handling, input validation, compatibility and tests. Distinguish verified defects from questions.',
    'Report actionable findings by severity, with file or line references when available. Explain impact and propose a focused fix.'
  ]],
  ['debugging', 'Debugging', 'Development', 'Narrow down failures with hypotheses and reproducible checks.', 'bug troubleshoot exception root cause', [
    'Summarize the expected and observed behavior. Collect relevant error messages, inputs and recent changes.',
    'List the strongest hypotheses and run or suggest a check that distinguishes them. Update the list as evidence changes.',
    'Explain the confirmed cause, smallest fix and regression check. Mark any remaining uncertainty.'
  ]],
  ['refactoring-plan', 'Refactoring Plan', 'Development', 'Plan a safe, incremental refactor with verification and rollback points.', 'architecture cleanup technical debt', [
    'Identify the behavior and interfaces that must remain stable. Map dependencies and note gaps in test coverage.',
    'Break the work into reviewable changes with a verification step after each one.',
    'Call out migration risks and give a way to revert each risky step.'
  ]],
  ['api-design', 'API Design', 'Development', 'Specify a clear API contract with examples and error behavior.', 'endpoint REST schema interfaces', [
    'Identify consumers, use cases and existing conventions. Describe the request and response shapes.',
    'Specify validation, authorization expectations, errors, idempotency and pagination where relevant.',
    'Show a representative success and error example. Identify choices that would affect existing clients.'
  ]],
  ['accessibility-review', 'Accessibility Review', 'Design', 'Review an interface for keyboard, screen reader and visual access.', 'a11y focus contrast website usability', [
    'Identify key user journeys and inspect their keyboard order, focus visibility and accessible controls.',
    'Look for missing names, unclear error messages and content that relies only on color or position.',
    'Separate confirmed observations from checks that require a browser or assistive technology. Suggest concrete fixes.'
  ]],
  ['interface-critique', 'Interface Critique', 'Design', 'Improve a screen’s hierarchy, spacing, clarity and interaction states.', 'frontend UI UX website layout visual design', [
    'Identify the main user task and where the screen makes it easy or hard to complete.',
    'Review hierarchy, typography, spacing, navigation, and empty, loading, error and success states.',
    'Prioritize a few specific changes and say how to tell whether each one improved the experience.'
  ]],
  ['test-plan', 'Test Plan', 'Testing', 'Write a test plan for a feature or regression fix.', 'qa coverage acceptance cases', [
    'Translate the expected behavior into observable outcomes. Identify representative inputs and boundary cases.',
    'Cover failure, recovery and existing workflows that the change could affect. Pick an appropriate test level for each case.',
    'Write the setup, action and expected result. Prioritize the tests most likely to catch a real regression.'
  ]],
  ['release-notes', 'Release Notes', 'Writing', 'Turn shipped changes into concise, user-facing release notes.', 'changelog launch update', [
    'Work from the supplied changes. Group confirmed user-facing benefits, fixes and migration details.',
    'Describe what changed in terms users recognize. Include a version or date only if supplied.',
    'Flag breaking changes and steps users need to take. Keep wording specific and avoid unsupported claims.'
  ]],
  ['documentation-review', 'Documentation Review', 'Writing', 'Make instructions easier to follow and verify.', 'readme guide tutorial editing setup', [
    'Identify the intended audience, starting point and end goal. Check that prerequisites appear before dependent steps.',
    'Look for ambiguous commands, examples, terms and expected results. Verify what the supplied context supports.',
    'Propose edits in reading order and list details that still need verification.'
  ]],
  ['research-brief', 'Research Brief', 'Research', 'Summarize sources, evidence gaps and competing explanations.', 'literature evidence compare citations', [
    'Define the research question and the scope of the evidence provided.',
    'Group findings by claim and track which source supports each one. Note material disagreements and limitations.',
    'Finish with a short synthesis, confidence where useful, and the questions new evidence could answer.'
  ]],
  ['data-quality-review', 'Data Quality Review', 'Data', 'Check a dataset for gaps, duplicates and inconsistent values.', 'spreadsheet csv missing outliers validation', [
    'Identify the expected schema, unit of observation and any known collection limits.',
    'Check or propose checks for missing values, duplicates, invalid categories, unit inconsistencies and unexpected ranges.',
    'Explain how material problems affect the intended analysis and propose a reproducible cleanup or follow-up.'
  ]],
  ['project-plan', 'Project Plan', 'Planning', 'Turn an objective into milestones, decisions and acceptance criteria.', 'roadmap dependencies product tasks', [
    'State the desired outcome and known constraints. List unresolved decisions that change the plan.',
    'Group the work into milestones with dependencies and observable completion criteria.',
    'Call out major risks, identify which work can run independently and make the first implementation step concrete.'
  ]]
];

module.exports = starter.map(([name, title, category, description, keywords, steps]) => ({
  id: 'orin:' + name,
  name, title, category, description, keywords,
  publisher: 'Orchestaff',
  version: '1',
  compatibility: 'all',
  requirements: 'Instructions only. Some checks may need access to the material being reviewed.',
  markdown: [
    '---', 'name: ' + name, 'description: ' + JSON.stringify(description), '---',
    '', '# ' + title, '', ...steps.map((step, index) => (index + 1) + '. ' + step), ''
  ].join('\n')
}));
