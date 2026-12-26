'use strict';
// Small JSON-Schema subset validator + "ask until valid" helper.

function validate(schema, value, at = '$') {
  const type = Array.isArray(value) ? 'array' : value === null ? 'null' : typeof value;
  const want = schema.type === 'integer' ? 'number' : schema.type;
  if (want && type !== want) return `${at}: expected ${schema.type}, got ${type}`;
  if (schema.type === 'integer' && !Number.isInteger(value)) return `${at}: expected integer`;
  if (schema.enum && !schema.enum.includes(value)) return `${at}: must be one of ${schema.enum.join('|')}`;
  if (type === 'object') {
    for (const k of schema.required || []) if (!(k in value)) return `${at}.${k}: missing`;
    for (const [k, v] of Object.entries(value)) {
      const sub = schema.properties?.[k];
      if (!sub) { if (schema.additionalProperties === false) return `${at}.${k}: unknown property`; continue; }
      const err = validate(sub, v, `${at}.${k}`);
      if (err) return err;
    }
  }
  if (type === 'array') {
    if (schema.maxItems != null && value.length > schema.maxItems) return `${at}: too many items`;
    if (schema.minItems != null && value.length < schema.minItems) return `${at}: too few items`;
    for (let i = 0; i < value.length; i++) {
      const err = schema.items && validate(schema.items, value[i], `${at}[${i}]`);
      if (err) return err;
    }
  }
  return null;
}

async function chatJSON(llm, profile, messages, schema, { retries = 2, signal } = {}) {
  const history = [...messages];
  let last = 'no output';
  for (let i = 0; i <= retries; i++) {
    const { message } = await llm.chat(profile, { messages: history, schema, signal });
    try {
      const obj = JSON.parse(message.content);
      last = validate(schema, obj);
      if (!last) return obj;
    } catch (e) { last = `invalid JSON: ${e.message}`; }
    history.push({ role: 'assistant', content: message.content },
                 { role: 'user', content: `That was rejected (${last}). Reply with corrected JSON only.` });
  }
  throw new Error(`Structured output failed: ${last}`);
}

module.exports = { validate, chatJSON };
