// Turns titles into URL slugs. Known problems are listed in TASK.md.
export function slugify(title) {
  return String(title).toLowerCase().replace(/[^a-z0-9]/g, "-");
}
