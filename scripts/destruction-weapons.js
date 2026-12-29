const MODULE_ID = "spheres-of-power";
const BLADE = "destructionBlade";
const WEAPON = "energyWeapon";
const PHYSICAL = new Set(["bludgeoning", "piercing", "slashing"]);

function weaponState(data, results) {
    return {
        cast: data.guid, type: data.damageType,
        expires: game.time.worldTime + 60, combat: data.combat, round: data.round,
        concentration: results.message?.system?.concentration ?? null
    };
}

function expired(actor, state) {
    if (state.concentration && !actor.effects.get(state.concentration)?.active) return true;
    if (game.time.worldTime >= state.expires) return true;
    return state.combat && game.combat?.id === state.combat && game.combat.round >= state.round + 10;
}

export async function bindBlade(weapons, data, results) {
    const state = weaponState(data, results);
    for (const weapon of weapons) await weapon.setFlag(MODULE_ID, BLADE, state);
}

export async function createEnergyWeapon(actor, weapon, data, results) {
    if (!weapon?.isOwner) return;
    const source = weapon.toObject();
    delete source._id;
    delete source.folder;
    source.name = `${game.i18n.localize("SOP.Destruction.EnergyWeapon")} — ${source.name}`;
    source.system.equipped = true;
    source.system.quantity = 1;
    source.system.properties = [...new Set([...(source.system.properties ?? []), "mgc"])];
    source.flags[MODULE_ID] ??= {};
    source.flags[MODULE_ID][WEAPON] = weaponState(data, results);
    if (data.shapeAugments.includes(0)) {
        for (const original of Object.values(source.system.activities ?? {})) {
            if (original.type !== "attack") continue;
            const activity = foundry.utils.deepClone(original);
            activity._id = foundry.utils.randomID();
            activity.name = game.i18n.localize("SOP.Destruction.WeaponSpellAttack");
            activity.sort += 1000;
            activity.attack.flat = true;
            activity.attack.bonus = "@spheres.attack";
            activity.attack.ability = "none";
            activity.attack.type.classification = "spell";
            source.system.activities[activity._id] = activity;
        }
    }
    await actor.createEmbeddedDocuments("Item", [source]);
}

function changeDamage(config, state) {
    for (const roll of config.rolls) {
        const { type, types } = roll.options;
        if (PHYSICAL.has(type)) roll.options.type = state.type;
        if (types) roll.options.types = [...new Set(types.map(entry => PHYSICAL.has(entry) ? state.type : entry))];
    }
}

export function registerDestructionWeapons() {
    Hooks.on("dnd5e.preRollDamage", config => {
        const item = config.subject?.item;
        if (!item?.actor || item.type !== "weapon") return;
        const energy = item.getFlag(MODULE_ID, WEAPON);
        if (energy && expired(item.actor, energy)) return false;
        const blade = item.getFlag(MODULE_ID, BLADE);
        const state = energy ?? (blade && !expired(item.actor, blade) ? blade : null);
        if (state) changeDamage(config, state);
    });

    Hooks.on("dnd5e.preRollAttack", config => {
        const item = config.subject?.item;
        const state = item?.getFlag(MODULE_ID, WEAPON);
        if (!state) return;
        if (expired(item.actor, state)) return false;
    });

    async function clean(actor) {
        if (!actor?.isOwner || (game.users.activeGM && !game.user.isGM)) return;
        const weaponIds = [];
        const bladeIds = [];
        for (const item of actor.items) {
            const weapon = item.getFlag(MODULE_ID, WEAPON);
            const blade = item.getFlag(MODULE_ID, BLADE);
            if (weapon && expired(actor, weapon)) weaponIds.push(item.id);
            if (blade && expired(actor, blade)) bladeIds.push(item.id);
        }
        if (weaponIds.length) await actor.deleteEmbeddedDocuments("Item", weaponIds);
        for (const id of bladeIds) await actor.items.get(id)?.unsetFlag(MODULE_ID, BLADE);
    }

    function cleanAll() {
        const actors = new Map(game.actors.contents.map(actor => [actor.uuid, actor]));
        for (const token of canvas.tokens?.placeables ?? []) {
            if (token.actor) actors.set(token.actor.uuid, token.actor);
        }
        for (const actor of actors.values()) clean(actor).catch(error =>
            Hooks.onError("Spheres of Power | Destruction weapons", error, { log: "error" }));
    }

    Hooks.on("deleteActiveEffect", effect => {
        if (effect.parent instanceof Actor) clean(effect.parent).catch(error =>
            Hooks.onError("Spheres of Power | Destruction weapons", error, { log: "error" }));
    });
    Hooks.on("updateWorldTime", cleanAll);
    Hooks.on("updateCombat", cleanAll);
}
