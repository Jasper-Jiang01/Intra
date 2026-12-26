import assert from 'node:assert/strict';
import ts from 'typescript';

// Compile a model-authored condition, never a free-form patch or command. Only
// comparisons over the two existing locals and literal string lists are legal.
export function validateCondition(code) {
  assert.ok(typeof code === 'string' && code.length < 3000 && !/[^a-zA-Z0-9_ :.'",()\[\]&|!=\n\t]/.test(code));
  const file = ts.createSourceFile('guard.ts', '(' + code + ')', ts.ScriptTarget.Latest, true);
  assert.ok(!file.parseDiagnostics.length && file.statements.length === 1);
  const stmt = file.statements[0];
  assert.ok(ts.isExpressionStatement(stmt));
  function valid(node) {
    if (ts.isParenthesizedExpression(node)) return valid(node.expression);
    if (ts.isIdentifier(node)) return ['error', 'code', 'undefined', 'Error'].includes(node.text);
    if (ts.isStringLiteral(node)) return /^(?:net::ERR_[A-Z0-9_]+|undefined|string|Error)$/.test(node.text);
    if (ts.isPropertyAccessExpression(node)) return node.expression.getText() === 'error' && ['message', 'name'].includes(node.name.text);
    if (ts.isTypeOfExpression(node)) return valid(node.expression);
    if (ts.isBinaryExpression(node)) return ['===', '!==', '&&', '||', 'instanceof'].includes(node.operatorToken.getText())
      && valid(node.left) && valid(node.right);
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
      const receiver = node.expression.expression;
      return ts.isArrayLiteralExpression(receiver) && receiver.elements.every(e => ts.isStringLiteral(e) && valid(e))
        && node.expression.name.text === 'includes' && node.arguments.length === 1 && valid(node.arguments[0]);
    }
    return false;
  }
  assert.ok(valid(stmt.expression), 'Out-of-scope model edit');
  return code;
}
