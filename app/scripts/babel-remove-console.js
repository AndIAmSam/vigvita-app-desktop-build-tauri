/**
 * Plugin Babel ligero sin dependencias externas que elimina llamadas
 * `console.log`, `console.warn`, `console.info`, `console.debug` y `console.trace`
 * exclusivamente en compilaciones de producción.
 */
const REMOVED_METHODS = new Set(["log", "warn", "info", "debug", "trace"]);

module.exports = function removeConsoleInProduction({ types: t }) {
  return {
    name: "vigadn-remove-console-prod",
    visitor: {
      CallExpression(path) {
        const callee = path.get("callee");
        if (!callee.isMemberExpression()) return;
        const obj = callee.get("object");
        const prop = callee.get("property");

        const isConsole = obj.isIdentifier({ name: "console" });
        const methodName = callee.node.computed
          ? prop.isStringLiteral()
            ? prop.node.value
            : null
          : prop.isIdentifier()
            ? prop.node.name
            : null;

        if (!isConsole || !methodName || !REMOVED_METHODS.has(methodName)) {
          return;
        }

        if (path.parentPath.isExpressionStatement()) {
          path.parentPath.remove();
        } else {
          path.replaceWith(t.unaryExpression("void", t.numericLiteral(0)));
        }
      },
    },
  };
};
