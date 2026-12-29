import { blastTier, getRider, TARGETED_RIDERS } from "./destruction-rules.js";
import { siphonPoint } from "./destruction-points.js";

const LOCAL = key => game.i18n.localize(`SOP.Destruction.${key}`);
const processing = new Set();
const notifyError = error => Hooks.onError("Spheres of Power | Destruction", error, { log: "error", notify: "error" });
const damageTypeLabel = type => game.i18n.localize(CONFIG.DND5E.damageTypes[type]?.label ?? type);

function effectData(type, data, actor) {
    const augmented = data.typeAugments.includes(0);
    const rider = getRider(type, data.typeAugments);
    const modes = CONST.ACTIVE_EFFECT_MODES;
    const changes = [];
    if (type === "razor-wind") changes.push({ key: "system.attributes.ac.bonus", mode: modes.ADD, value: "-1" });
    if ((type === "ice" && !augmented) || type === "hindering") {
        const movement = actor.system.attributes?.movement ?? {};
        for (const [mode, speed] of Object.entries(movement)) {
            if (mode in CONFIG.DND5E.movementTypes && Number(speed) > 5) changes.push({
                key: `system.attributes.movement.${mode}`, mode: modes.ADD, value: String(-Math.min(10, speed - 5))
            });
        }
        rider.duration = { seconds: 60, rounds: 10 };
    }
    if (type === "draining" || (type === "scorching" && augmented)) {
        changes.push({ key: "system.attributes.exhaustion", mode: modes.ADD, value: "1" });
        rider.duration = type === "draining" ? { rounds: data.proficient, seconds: data.proficient * 6 } : {};
    }
    if (type === "ice" && augmented) rider.duration = { rounds: data.proficient, seconds: data.proficient * 6 };
    if (type === "fire" && augmented) rider.status = "frightened";
    return { rider, changes };
}

function controlledActors() {
    const targets = [...game.user.targets].map(token => token.actor);
    const controlled = (canvas.tokens?.controlled ?? []).map(token => token.actor);
    return [...new Map((targets.length ? targets : controlled).filter(actor => actor?.isOwner)
        .map(actor => [actor.uuid, actor])).values()];
}

function addButton(container, label, callback) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = label;
    button.addEventListener("click", async event => {
        event.preventDefault();
        button.disabled = true;
        try {
            await callback(event);
        } catch (error) {
            notifyError(error);
        } finally {
            button.disabled = false;
        }
    });
    container.append(button);
}

function addParagraph(container, text) {
    const paragraph = document.createElement("p");
    paragraph.textContent = text;
    container.append(paragraph);
}

function getDuration(data) {
    const value = Number(data.duration?.value) || 0;
    const units = data.duration?.units;
    return value * ({ round: 6, minute: 60, hour: 3600 }[units] ?? 0);
}

function activeCast(data, message, caster) {
    const duration = getDuration(data);
    if (duration && game.time.worldTime >= data.worldTime + duration) return false;
    if (duration && data.combat && game.combat?.id === data.combat
        && ((game.combat.round - data.round) * 6 > duration
            || ((game.combat.round - data.round) * 6 === duration && game.combat.turn >= data.turn))) return false;
    const concentration = message.system?.concentration;
    return !concentration || Boolean(message.getFlag("spheres-of-power", "released") || caster?.effects.get(concentration)?.active);
}

function sourceMessage(message) {
    return message?.getOriginatingMessage?.() ?? message;
}

function saveResult(card, actor, dc) {
    const saves = card?.getAssociatedRolls?.("save") ?? [];
    const result = saves.filter(message => message.getAssociatedActor()?.uuid === actor.uuid
        && !message.flags?.["spheres-of-power"]?.destructionSecondarySave).at(-1);
    return result?.rolls[0] ? result.rolls[0].total >= dc : undefined;
}

function specialTarget(data, actor) {
    if (data.type === "vivacity") {
        return String(actor.system.details?.type?.value ?? actor.system.details?.race ?? "").toLowerCase() === "undead";
    }
    if (data.type === "dismissing") return actor.statuses.has("summoned")
        || Boolean(actor.getFlag("dnd5e", "summon"));
    if (data.type === "lightning") return [...actor.items].some(item =>
        item.type === "equipment" && item.system.equipped && item.flags?.["spheres-of-power"]?.metal === true);
    return false;
}

export function registerDestructionResolution({ moduleId, flag, followUp, repeatable, release, endConcentration }) {
    const getCast = message => sourceMessage(message)?.getFlag?.(moduleId, flag) ?? message?.getFlag?.(moduleId, flag);
    const applied = new Set();
    const benefits = new Set();
    const getEffects = actor => actor?.effects?.filter(effect => effect.active && effect.getFlag(moduleId, "destructionEffect"))
        .map(effect => ({ effect, ...effect.getFlag(moduleId, "destructionEffect") })) ?? [];

    function rollMode(config, mode) {
        for (const roll of config.rolls) roll.options[mode] = true;
    }

    function rangedRollEffects(config, event, attacks) {
        const actor = config.subject?.actor;
        const target = [...game.user.targets].filter(token => token.actor).map(token => token.actor)[0];
        for (const state of getEffects(actor)) {
            const primary = state.augments.includes(0);
            if ((state.type === "psionic" && target?.uuid === state.caster) || (state.type === "radiant" && !primary)
                || (state.type === "cursed" && primary)) rollMode(config, "disadvantage");
        }
        if (attacks && getEffects(target).some(state => state.type === "gravity" && actor?.uuid !== target.uuid)) {
            rollMode(config, "advantage");
        }
        if (!event || !attacks) return;
        const card = game.messages.get(event.target?.closest("[data-message-id]")?.dataset.messageId);
        const data = getCast(card);
        if (!data || data.form !== "ray" || !data.shapeAugments.includes(0)) return;
        if (game.user.targets.size !== 1 || !target) {
            ui.notifications.warn(LOCAL("RayTarget"));
            return false;
        }
        const rolls = card.getAssociatedRolls("attack");
        if (rolls.length >= blastTier(data.level) + 1
            || rolls.some(roll => roll.getFlag("dnd5e", "targets")?.some(previous => previous.uuid === target.uuid))) {
            ui.notifications.warn(LOCAL("RayTarget"));
            return false;
        }
    }

    async function applyRider(actor, data, { event, rollSave = false, part = "primary" } = {}) {
        if (!actor.isOwner || data.excluded.includes(actor.uuid)) return;
        const { rider, changes } = effectData(data.type, data, actor);
        if (rider.save && !rollSave) return;
        const key = `${data.guid}:${actor.uuid}:${part}`;
        if (applied.has(key) || processing.has(key)) return;
        processing.add(key);
        try {
            if (rider.save) {
                const result = await actor.rollSavingThrow({
                    ability: rider.save, target: data.dc, event
                }, {}, { data: { flags: { [moduleId]: { destructionSecondarySave: true } } } });
                if (!result?.length) return;
                if (result[0].total >= data.dc) {
                    applied.add(key);
                    return;
                }
            }
            if (data.type === "draining" && actor.effects.some(e => e.getFlag(moduleId, "destructionEffect")?.type === "draining"
                && e.active)) return;
            if (data.type === "scorching" && Number(actor.system.attributes.exhaustion) > 0) return;
            const ruleEffect = ["beshadowed", "bramble", "cursed", "fire", "confining", "dismissing", "teleporting",
                "psychic-deluge", "form-breaking", "hindering", "entropic", "slowing", "degrading", "illuminating",
                "ink", "necrotic", "psionic", "tribunal", "bewildering", "drowning", "disrupting", "gravity",
                "restraining", "radiant", "gale", "lightning", "warding"].includes(data.type);
            if (rider.status || changes.length || ruleEffect) {
                const status = CONFIG.statusEffects.find(effect => effect.id === rider.status);
                if (rider.status && actor.system.traits?.ci?.value?.has(rider.status) && !changes.length) {
                    applied.add(key);
                    return;
                }
                await actor.createEmbeddedDocuments("ActiveEffect", [{
                    name: data.typeName,
                    img: status?.img || "icons/svg/aura.svg",
                    description: [data.description, ...data.selectedText].map(text =>
                        `<p>${foundry.utils.escapeHTML(text)}</p>`).join(""),
                    origin: data.actor,
                    statuses: rider.status ? [rider.status] : [],
                    duration: rider.duration ?? {},
                    changes,
                    flags: { [moduleId]: { destructionEffect: {
                        cast: data.guid, type: data.type, repeat: rider.repeat ?? null, dc: data.dc, caster: data.actor,
                        augments: data.typeAugments, ability: data.hinderedAbility, level: data.level
                    } } }
                }]);
            }
            applied.add(key);
        } finally {
            processing.delete(key);
        }
    }

    async function applyBenefit(actor, data) {
        if (!actor.isOwner || benefits.has(data.guid)) return;
        benefits.add(data.guid);
        if (data.type === "invigorating") {
            if (data.typeAugments.includes(1)) await actor.applyDamage([{ type: "healing", value: data.dice }]);
            else await actor.applyTempHP(data.dice);
        }
    }

    async function repeatSave(actor, state, event) {
        const result = await actor.rollSavingThrow({ ability: state.repeat, target: state.dc, event }, {}, {
            data: { flags: { [moduleId]: { destructionSecondarySave: true } } }
        });
        if (!result?.length) return;
        if (result[0].total >= state.dc) return state.effect.delete();
        if (state.type === "fire") {
            const roll = await new Roll(`${blastTier(state.level)}d8`).evaluate();
            return roll.toMessage({
                flavor: `${foundry.utils.escapeHTML(state.effect.name)} · ${foundry.utils.escapeHTML(damageTypeLabel("fire"))}`,
                speaker: ChatMessage.getSpeaker({ actor })
            });
        }
    }

    Hooks.on("dnd5e.preRollAttack", config => {
        if (rangedRollEffects(config, config.event, true) === false) return false;
        const data = config.subject?.item?.getFlag(moduleId, flag);
        if (!data) return;
        const targets = [...game.user.targets].map(token => token.actor).filter(Boolean);
        if (targets.length !== 1 && targets.length) return;
        if (targets.some(actor => data.excluded.includes(actor.uuid))) return false;
        if (!data.guided && !targets.some(actor => specialTarget(data, actor))) return;
        for (const roll of config.rolls) {
            if (data.guided && roll.options.advantage) {
                // Foundry still displays the normal attack roll. The chat card
                // supplies the optional single-die reroll when advantage already applies.
                continue;
            }
            roll.options.advantage = true;
        }
    });

    Hooks.on("dnd5e.preRollSavingThrow", (config, _dialog, message) => {
        const associated = game.messages.get(config.event?.target?.closest("[data-message-id]")?.dataset.messageId);
        const sourceActivity = associated?.getAssociatedActivity?.();
        const sourceCaster = associated?.getAssociatedActor?.();
        const sphere = sourceActivity?.item?.getFlag(moduleId, "sphere");
        const school = sourceActivity?.item?.system?.school;
        for (const state of getEffects(config.subject)) {
            const primary = state.augments.includes(0);
            const bySphere = { ink: "dark", necrotic: "death", tribunal: "fate", bewildering: "illusion", gravity: "telekinesis" };
            if ((bySphere[state.type] && sphere === bySphere[state.type] && (state.type !== "gravity" || primary))
                || (state.type === "necrotic" && school === "nec") || (state.type === "bewildering" && school === "ill")
                || (state.type === "psionic" && primary && sourceCaster?.uuid === state.caster)
                || (state.type === "entropic" && (primary || ["str", "dex", "con"].includes(config.ability)))
                || state.type === "cursed") rollMode(config, "disadvantage");
        }
        if (message.data?.flags?.[moduleId]?.destructionSecondarySave) return;
        const data = getCast(associated);
        const actor = config.subject;
        if (!data || !actor?.uuid) return;
        if (data.excluded.includes(actor.uuid)) return false;
        if (specialTarget(data, actor)) for (const roll of config.rolls) roll.options.disadvantage = true;
    });

    for (const hook of ["preRollSkill", "preRollAbilityCheck"]) Hooks.on(`dnd5e.${hook}`, config => {
        for (const state of getEffects(config.subject)) {
            if (state.type === "cursed" || (state.type === "hindering" && state.augments.includes(0) && config.ability === state.ability)
                || (state.type === "form-breaking" && ["ath", "acr"].includes(config.skill))
                || (state.type === "illuminating" && config.skill === "ste")) rollMode(config, "disadvantage");
        }
    });
    Hooks.on("dnd5e.preRollConcentration", config => {
        if (getEffects(config.subject).some(state => state.type === "disrupting")) rollMode(config, "disadvantage");
    });

    Hooks.on("dnd5e.preCalculateDamage", (actor, damages, options) => {
        const data = getCast(options.origin ?? options.originatingMessage);
        if (!data || !damages.some(damage => damage.type === data.damageType)) return;
        if (data.excluded.includes(actor.uuid)) {
            for (const damage of damages) damage.value = 0;
            return;
        }
        if (data.penetrating) options.downgrade = new Set([data.damageType, "ALL", ...(options.downgrade instanceof Set ? options.downgrade : [])]);
        if (data.nonmagical) for (const damage of damages) damage.properties?.delete("mgc");
        if (data.type === "disintegrate" && actor.type === "object") for (const damage of damages) damage.value *= 2;
    });

    Hooks.on("dnd5e.calculateDamage", (actor, damages, options) => {
        const message = options.origin ?? options.originatingMessage;
        const data = getCast(message);
        if (data?.scorching && damages.amount > 0) damages.amount += data.scorching;
        if (damages.amount <= 0) return;
        const origin = message?.getAssociatedActor?.();
        const ward = getEffects(origin).find(effect => effect.type === "warding" && effect.caster === actor.uuid);
        if (!ward) return;
        let reduction = 0;
        for (const damage of damages) {
            if (damage.value <= 0 || damage.active?.all?.resistance || damage.active?.type?.resistance
                || !(damage.type in CONFIG.DND5E.damageTypes)) continue;
            const half = Math.floor(damage.value / 2);
            reduction += damage.value - half;
            damage.value = half;
        }
        damages.amount = Math.max(0, Math.trunc(damages.amount - reduction));
        options.destructionWard = ward.effect;
    });

    Hooks.on("dnd5e.applyDamage", (actor, amount, options) => {
        if (options.destructionWard?.isOwner) options.destructionWard.delete().catch(notifyError);
        const card = sourceMessage(options.origin ?? options.originatingMessage);
        const data = getCast(card);
        if (!data || amount <= 0 || data.excluded.includes(actor.uuid)) return;
        const save = saveResult(card, actor, data.dc);
        if (save === true || (save === undefined && options.multiplier === 0.5)) return;
        if (data.type === "invigorating") fromUuid(data.actor).then(caster => caster && applyBenefit(caster, data)).catch(notifyError);
        if (data.type === "siphoning" && (data.cost > 0 || actor.system.spheres?.casterLevel > 0
            || actor.items.some(item => item.type === "spell" || item.system.spellcasting?.progression))) {
            fromUuid(data.actor).then(caster => caster && siphonPoint(caster, data)).catch(notifyError);
        }
        if (!TARGETED_RIDERS.has(data.type)) applyRider(actor, data, { part: card.id }).catch(notifyError);
    });

    Hooks.on("dnd5e.restCompleted", actor => {
        if (!actor.isOwner) return;
        const remove = actor.effects.filter(effect => effect.getFlag(moduleId, "destructionEffect")?.type === "scorching");
        if (remove.length) actor.deleteEmbeddedDocuments("ActiveEffect", remove.map(effect => effect.id)).catch(notifyError);
    });

    Hooks.on("renderChatMessageHTML", (message, html) => {
        const data = message.getFlag(moduleId, flag);
        if (!data || !message.isContentVisible) return;
        const body = html.querySelector(".message-content");
        if (!body) return;
        const details = document.createElement("details");
        const summary = document.createElement("summary");
        summary.textContent = `${data.typeName} · ${damageTypeLabel(data.damageType)} · ${data.cost} ${LOCAL("Points")}`;
        details.append(summary);
        if (data.description) addParagraph(details, data.description);
        for (const paragraph of data.selectedText) addParagraph(details, paragraph);
        if (!data.followUp && data.shapeText) {
            const shape = document.createElement("details");
            const heading = document.createElement("summary");
            heading.textContent = data.shapeName;
            shape.append(heading);
            addParagraph(shape, data.shapeText);
            details.append(shape);
        }
        body.append(details);
        const caster = fromUuidSync(data.actor, { strict: false });
        const controls = document.createElement("div");
        controls.classList.add("card-buttons");
        body.append(controls);
        const rider = getRider(data.type, data.typeAugments);
        const hasHit = data.followUp || Boolean(message.getAssociatedActivity?.()?.damage?.parts?.length);
        if ((rider.save || rider.status || TARGETED_RIDERS.has(data.type)) && hasHit) {
            addButton(controls, LOCAL("Rider"), async event => {
                const targets = controlledActors();
                if (!targets.length) return ui.notifications.warn(LOCAL("ChooseTarget"));
                const limit = data.type === "warding" && data.typeAugments.includes(0) ? data.proficient : 1;
                const candidates = TARGETED_RIDERS.has(data.type) ? targets.slice(0, limit) : targets;
                for (const actor of candidates) {
                    if (saveResult(message, actor, data.dc) === true) continue;
                    if (data.type === "vivacity" && !specialTarget(data, actor)) continue;
                    await applyRider(actor, data, { event, rollSave: true, part: message.id });
                }
            });
        }
        if (rider.repeat && hasHit) {
            addButton(controls, LOCAL("RepeatSave"), async event => {
                const actors = controlledActors();
                if (!actors.length) return ui.notifications.warn(LOCAL("ChooseTarget"));
                for (const actor of actors) {
                    const state = getEffects(actor).find(entry => entry.cast === data.guid && entry.repeat);
                    if (state) await repeatSave(actor, state, event);
                }
            });
        }
        if (caster?.isOwner && !data.followUp && repeatable.has(data.form)) {
            const isOrb = data.form === "explosive-orb";
            const unusedOrb = data.shapeAugments.includes(0) && !message.getFlag(moduleId, "detonated");
            if ((!isOrb || unusedOrb) && !["aura", "energy-weapon", "chain-blast", "tether"].includes(data.form)) {
                addButton(controls, LOCAL(data.form === "blade" ? "BladeCritical" : isOrb ? "Detonate" : "Resolve"), async () => {
                    if (!activeCast(data, message, caster)) return ui.notifications.warn(LOCAL("Expired"));
                    return followUp(message, data);
                });
            }
            if (["aura", "sphere", "tether", "chain-blast", "blade"].includes(data.form)) {
                addButton(controls, LOCAL("ResolveBonus"), async () => {
                    if (!activeCast(data, message, caster)) return ui.notifications.warn(LOCAL("Expired"));
                    return followUp(message, data, { bonus: true });
                });
            }
            if (isOrb && unusedOrb && data.shapeAugments.includes(1)) {
                addButton(controls, LOCAL("DetonateReaction"), async () => {
                    if (!activeCast(data, message, caster)) return ui.notifications.warn(LOCAL("Expired"));
                    return followUp(message, data, { reaction: true });
                });
            }
            if (message.system?.concentration && release?.(data) && !message.getFlag(moduleId, "released")) {
                addButton(controls, LOCAL("ReleaseConcentration"), () => endConcentration(message, data, caster));
            }
        }
        if (caster?.isOwner && data.type === "invigorating") {
            addButton(controls, LOCAL("ApplyBenefit"), () => applyBenefit(caster, data));
        }
        if (caster?.isOwner && data.type === "siphoning" && hasHit) {
            addButton(controls, LOCAL("Siphon"), () => siphonPoint(caster, data));
        }
        if (caster?.isOwner && data.form === "ray" && data.shapeAugments.includes(0)) {
            addParagraph(details, game.i18n.format("SOP.Destruction.RayCount", { count: 1 + blastTier(data.level) }));
        }
    });
}
