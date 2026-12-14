# Slug task

Improve `src/slug.js` in four steps. Keep `npm test` passing after every step.

1. Collapse runs of separators into one `-`, and trim leading/trailing `-`
   (`"  Hello,   World! "` → `"hello-world"`).
2. Strip accents instead of dropping letters (`"Crème brûlée"` → `"creme-brulee"`).
3. Add an optional second argument `{ maxLength }`: cut the slug to at most `maxLength`
   characters at a word boundary, never ending with `-`.
4. Add `uniqueSlug(title, existing)`, which returns `slugify(title)`, or the first of `-2`, `-3`, …
   appended that is not in the `existing` array.
