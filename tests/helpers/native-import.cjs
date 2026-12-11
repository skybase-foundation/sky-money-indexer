// Loaded with require() so that this import() is Node's own, not Vitest's.
module.exports = (url) => import(url);
