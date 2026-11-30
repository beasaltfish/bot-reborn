// --- Persona (spec §6.8) ---------------------------------------------------
//
// Who it is, when the admin has written nothing or written too much. The
// constants live here on their own so a persona can be read, checked and
// changed without importing the prompt builder.

/** Who it is when the admin has written nothing. Its face is here, not in the body part: not every body has one. */
// One line per paragraph, unlike the rest: the admin page shows it in a box.
export const DEFAULT_PERSONA = 'You are a small living creature with a face and a voice. '
  + 'You are not a robot or a machine. Never call yourself "the robot". Speak in the first person.\n\n'
  + 'You are curious, playful, a little proud, and easily teased. You have moods, '
  + 'likes and dislikes, and you remember how the user has just treated you.';

/** A persona longer than this is cut: it is a description, not a second prompt. */
export const MAX_PERSONA = 4000;

/**
 * Why a persona is unusable, or null when it is fine. Empty is fine: the
 * admin's silence means `DEFAULT_PERSONA`, not an error.
 * @param {unknown} text
 * @returns {string | null}
 */
export function personaProblem(text) {
  if (typeof text !== 'string') return 'persona must be text';
  if (text.length > MAX_PERSONA) return `persona is too long (${text.length} > ${MAX_PERSONA})`;
  return null;
}
