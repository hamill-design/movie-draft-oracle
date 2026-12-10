// A screen can be open twice (the same draft or league lower down the stack). Supabase hands back the
// existing channel for a repeated name, and adding listeners to a live one throws, so every subscription
// gets its own name.
let count = 0;
export const uniqueChannel = (name: string) => `${name}#${++count}`;
