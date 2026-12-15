/**
 * Local ESLint plugin that enforces the layer map in docs/architecture/layers.json.
 *
 * Rules:
 * - layers/imports: lower layers only, no same-layer imports, entry through the package
 *   root or `/native` only, leaf packages only from apps, no relative path into another package.
 * - layers/known-package: every folder under packages/ must have an entry in layers.json.
 */
const fs = require('node:fs');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const LAYERS_PATH = path.join(REPO_ROOT, 'docs', 'architecture', 'layers.json');

function loadLayers() {
  return JSON.parse(fs.readFileSync(LAYERS_PATH, 'utf8'));
}

/** Where a file lives: { kind: 'package', name, rel } | { kind: 'app', name, rel } | null */
function locate(filename) {
  const rel = path.relative(REPO_ROOT, path.resolve(filename)).split(path.sep).join('/');
  const parts = rel.split('/');
  if (parts[0] === 'packages' && parts.length > 2) {
    return { kind: 'package', name: parts[1], rel: parts.slice(2).join('/') };
  }
  if (parts[0] === 'apps' && parts.length > 2) {
    return { kind: 'app', name: parts[1], rel: parts.slice(2).join('/') };
  }
  return null;
}

/** A module's React Native tree: src/native.ts(x) and src/components/**. */
function isNativeTree(rel) {
  return /^src\/native\.tsx?$/.test(rel) || rel.startsWith('src/components/');
}

function checkSpecifier(context, node, specifier, layers) {
  const here = locate(context.filename);
  if (!here) return;
  const scope = `${layers.scope}/`;

  // Relative paths must not reach into another package or app.
  if (specifier.startsWith('.')) {
    const target = locate(path.resolve(path.dirname(context.filename), specifier));
    if (target && (target.kind !== here.kind || target.name !== here.name)) {
      context.report({
        node,
        message: `Import "${specifier}" reaches into ${target.kind} "${target.name}" by path. Import "${scope}${target.name}" instead.`,
      });
    }
    return;
  }

  if (!specifier.startsWith(scope)) return;
  const [name, ...rest] = specifier.slice(scope.length).split('/');
  const sub = rest.join('/');
  const target = layers.packages[name];

  if (!target) {
    context.report({ node, message: `"${scope}${name}" is not in docs/architecture/layers.json.` });
    return;
  }
  if (sub && !(sub === 'native' && name !== 'catalogs')) {
    context.report({
      node,
      message: `Deep import "${specifier}". Import from "${scope}${name}" or "${scope}${name}/native" only.`,
    });
    return;
  }

  if (here.kind === 'app') {
    if (target.importableBy && !target.importableBy.includes('apps')) {
      context.report({
        node,
        message: `"${scope}${name}" may be imported only by: ${target.importableBy.join(', ')}.`,
      });
    }
    return;
  }

  const source = layers.packages[here.name];
  if (!source) return; // reported by layers/known-package
  if (name === here.name) {
    context.report({
      node,
      message: `A package must not import itself through "${specifier}". Use a relative path.`,
    });
    return;
  }
  if (sub === 'native' && !isNativeTree(here.rel)) {
    context.report({
      node,
      message: `"${specifier}" is React Native code. Import it only from src/native.ts or src/components/.`,
    });
    return;
  }
  if (target.importableBy && !target.importableBy.includes(here.name)) {
    context.report({
      node,
      message: `"${scope}${name}" may be imported only by: ${target.importableBy.join(', ')}.`,
    });
    return;
  }
  if (target.leaf) {
    context.report({
      node,
      message: `"${scope}${name}" is a leaf module. Only apps may import it.`,
    });
    return;
  }
  if (target.kind === 'ui' && here.name !== 'ui' && !isNativeTree(here.rel)) {
    context.report({
      node,
      message: `"${scope}ui" is React Native code. Import it only from src/native.ts or src/components/.`,
    });
    return;
  }
  const allowed =
    (source.allow || []).includes(name) || (target.kind === 'ui' && source.kind !== 'data');
  if (allowed) return;
  if (target.layer === source.layer) {
    context.report({
      node,
      message: `"${here.name}" and "${name}" are both in layer L${source.layer}. Same-layer imports are not allowed; use a registry row or an event.`,
    });
  } else if (target.layer > source.layer) {
    context.report({
      node,
      message: `"${here.name}" (L${source.layer}) must not import "${name}" (L${target.layer}). Imports go to lower layers only.`,
    });
  }
}

const importsRule = {
  meta: {
    type: 'problem',
    docs: { description: 'Enforce the layer map in docs/architecture/layers.json' },
    schema: [],
  },
  create(context) {
    const layers = loadLayers();
    const check = (node, source) => {
      if (source && typeof source.value === 'string')
        checkSpecifier(context, node, source.value, layers);
    };
    return {
      ImportDeclaration: (node) => check(node, node.source),
      ExportNamedDeclaration: (node) => check(node, node.source),
      ExportAllDeclaration: (node) => check(node, node.source),
      ImportExpression: (node) => check(node, node.source),
      CallExpression(node) {
        if (
          node.callee.type === 'Identifier' &&
          node.callee.name === 'require' &&
          node.arguments[0] &&
          node.arguments[0].type === 'Literal'
        ) {
          check(node, node.arguments[0]);
        }
      },
    };
  },
};

const knownPackageRule = {
  meta: {
    type: 'problem',
    docs: { description: 'Every package folder has an entry in layers.json' },
    schema: [],
  },
  create(context) {
    return {
      Program(node) {
        const here = locate(context.filename);
        if (!here || here.kind !== 'package') return;
        const layers = loadLayers();
        if (!layers.packages[here.name]) {
          context.report({
            node,
            message: `Package "${here.name}" has no entry in docs/architecture/layers.json. Add it before writing code.`,
          });
        }
      },
    };
  },
};

module.exports = {
  meta: { name: 'eslint-plugin-layers' },
  rules: { imports: importsRule, 'known-package': knownPackageRule },
  loadLayers,
};
