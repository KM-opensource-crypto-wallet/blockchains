// Every key name that may only ever hold a secret, anywhere in wallet state. In
// a file without imports, because the connection to our server uses it too
// (config/requestFields.js).
export const SECRET_FIELD_NAMES = Object.freeze([
  'phrase',
  'privateKey',
  'extendedPrivateKey',
  'secretCodeHash',
  'secretCodeSalt',
]);
