const MODULE_ID = "spheres-of-power";
const SIPHON = "siphonedPoints";
const VALUE = "system.spheres.spellPoints.temporary";
const gaining = new Set();

function activeWindow(actor, state) {
    if (!state) return false;
    if (!state.combat) return game.time.worldTime < state.expires;
    const combat = game.combats?.get(state.combat);
    const ownTurn = combat?.turns?.findIndex(combatant => combatant.actor?.uuid === actor.uuid);
    if (ownTurn === undefined || ownTurn < 0) return game.time.worldTime < state.expires;
    return combat.round < state.endRound || (combat.round === state.endRound && combat.turn < ownTurn);
}

export function temporaryPoints(actor, value = actor.system.spheres?.spellPoints?.temporary) {
    return activeWindow(actor, actor.getFlag(MODULE_ID, SIPHON)) ? Number(value) || 0 : 0;
}

export async function siphonPoint(actor, data) {
    const maximum = Math.floor(data.proficient / 2);
    if (!actor.isOwner || !actor.system.spheres || maximum < 1 || gaining.has(actor.uuid)) return;
    const previous = actor.getFlag(MODULE_ID, SIPHON);
    const used = activeWindow(actor, previous) ? previous : null;
    if (used?.casts.includes(data.guid) || (used?.casts.length ?? 0) >= maximum) return;
    const combat = game.combat;
    const ownTurn = combat?.turns?.findIndex(combatant => combatant.actor?.uuid === actor.uuid) ?? -1;
    const state = {
        casts: [...(used?.casts ?? []), data.guid], expires: game.time.worldTime + 6,
        combat: ownTurn >= 0 ? combat.id : null,
        endRound: ownTurn >= 0 ? combat.round + Number(combat.turn >= ownTurn) : null
    };
    gaining.add(actor.uuid);
    try {
        await actor.update({
            [VALUE]: temporaryPoints(actor) + 1,
            [`flags.${MODULE_ID}.${SIPHON}`]: state
        });
    } finally {
        gaining.delete(actor.uuid);
    }
}
