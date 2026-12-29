import {
    BLAST_TYPES, CHROMATIC_AUGMENTED, CHROMATIC_CHOICE, CHROMATIC_TYPES, blastTier, damageDice
} from "./destruction-rules.js";
import { registerDestructionResolution } from "./destruction-resolution.js";
import { bindBlade, createEnergyWeapon, registerDestructionWeapons } from "./destruction-weapons.js";
import { temporaryPoints } from "./destruction-points.js";

const MODULE_ID = "spheres-of-power";
const POINTS = "spheres.spellPoints.value";
const TEMPORARY_POINTS = "spheres.spellPoints.temporary";
const FLAG = "destructionCast";
const CASTING = new Set();
const PREPARE_ONLY = new Set(["aura", "blade", "cloud", "sphere", "wall"]);
const REPEATABLE = new Set(["aura", "blade", "chain-blast", "cloud", "energy-weapon", "explosive-orb", "sphere", "tether", "wall"]);
const LOCAL = key => game.i18n.localize(`SOP.Destruction.${key}`);
const flags = item => item.flags?.[MODULE_ID];
const talentId = item => flags(item)?.talent;
const spellCost = activity => activity.consumption.targets.filter(t => t.type === "attribute" && t.target === POINTS)
    .reduce((total, target) => total + Number(target.value || 0), 0);
const activityFlags = activity => activity.flags?.[MODULE_ID];
const damageLabel = type => game.i18n.localize(CONFIG.DND5E.damageTypes[type]?.label ?? type);

let catalogPromise;
function getCatalog() {
    if (catalogPromise) return catalogPromise;
    catalogPromise = Promise.all(["spheres", "magic-talents"].map(pack =>
        game.packs.get(`${MODULE_ID}.${pack}`).getDocuments()))
        .then(docs => new Map(docs.flat().filter(item => flags(item)?.sphere === "destruction")
            .map(item => [talentId(item) ?? "base", item])))
        .catch(error => {
            catalogPromise = null;
            throw error;
        });
    return catalogPromise;
}

function escape(value) {
    return foundry.utils.escapeHTML(String(value));
}

function select(name, label, choices) {
    return `<div class="form-group"><label>${escape(label)}</label><div class="form-fields"><select name="${name}">${choices
        .map(([value, title]) => `<option value="${escape(value)}">${escape(title)}</option>`).join("")}</select></div></div>`;
}

async function prompt(title, content, { groups = [], label = LOCAL("Options"), cost, limit } = {}) {
    const selected = new Set();
    const choices = new Map(groups.flatMap(group => group.choices.map(option => {
        const display = option.cost ? `${option.name} (+${option.cost} ${LOCAL("Points")})` : option.name;
        return [option.key, { ...option, display }];
    })));
    if (choices.size) content += `
        <div class="sop-option-picker">
            <div class="sop-option-controls">
                <select aria-label="${escape(label)}">
                    <option value="">${escape(label)}</option>
                    ${groups.filter(group => group.choices.length).map(group => `
                        <optgroup label="${escape(group.label)}">
                            ${group.choices.map(({ key }) => `<option value="${escape(key)}">${escape(choices.get(key).display)}</option>`).join("")}
                        </optgroup>`).join("")}
                </select>
                <button type="button" disabled>${escape(LOCAL("AddOption"))}</button>
            </div>
            <ul class="sop-option-selected" aria-label="${escape(LOCAL("SelectedOptions"))}" aria-live="polite" hidden></ul>
            <details class="sop-option-description" hidden>
                <summary>${escape(LOCAL("OptionDescription"))}</summary>
                <p></p>
            </details>
        </div>`;
    return foundry.applications.api.DialogV2.prompt({
        window: { title }, position: { width: 520, height: "auto" }, content, rejectClose: false,
        render: choices.size ? (_event, dialog) => {
            const picker = dialog.element.querySelector(".sop-option-picker");
            const field = picker.querySelector("select");
            const toggle = picker.querySelector("button");
            const list = picker.querySelector(".sop-option-selected");
            const details = picker.querySelector(".sop-option-description");
            const total = dialog.element.querySelector(".sop-option-cost");
            const update = () => {
                const option = choices.get(field.value);
                toggle.disabled = !option;
                toggle.textContent = LOCAL(selected.has(field.value) ? "RemoveOption" : "AddOption");
                details.hidden = !option?.description;
                details.querySelector("p").textContent = option?.description ?? "";
                for (const entry of field.options) {
                    if (choices.has(entry.value)) entry.textContent = (selected.has(entry.value) ? "✓ " : "")
                        + choices.get(entry.value).display;
                }
                list.replaceChildren(...[...selected].map(key => {
                    const entry = document.createElement("li");
                    entry.textContent = choices.get(key).display;
                    return entry;
                }));
                list.hidden = !selected.size;
                if (total) {
                    const amount = [...selected].reduce((sum, key) => sum + (choices.get(key).cost ?? 0), cost);
                    total.textContent = `${amount} / ${limit}`;
                }
            };
            toggle.addEventListener("click", () => {
                const option = choices.get(field.value);
                if (!option) return;
                if (selected.has(field.value)) selected.delete(field.value);
                else {
                    if (option.exclusive) {
                        for (const key of selected) {
                            if (choices.get(key).exclusive === option.exclusive) selected.delete(key);
                        }
                    }
                    selected.add(field.value);
                }
                update();
            });
            field.addEventListener("change", update);
            update();
        } : undefined,
        ok: {
            label: LOCAL("Confirm"),
            callback: (_event, button) => {
                const inputs = new FormData(button.form);
                for (const key of selected) inputs.set(key, "1");
                return inputs;
            }
        }
    });
}

function getShapeActivities(item) {
    return [...item.system.activities].filter(activity => {
        if (activityFlags(activity)?.generated || activity.activation.type === "bonus") return false;
        if (activity.damage?.parts?.some(part => part.custom?.formula?.includes("1 + floor"))) return false;
        return talentId(item) === "blade" ? activity.type === "utility" : ["attack", "save"].includes(activity.type);
    }).sort((a, b) => a.sort - b.sort);
}

async function chooseForm(activity, owned, catalog) {
    const options = [...owned].flatMap(([id, item]) => {
        if (flags(item).kind !== "blast-shape") return [];
        const [primary, ...variants] = getShapeActivities(catalog.get(id) ?? item);
        return primary ? [{ item, activity: primary, variants }] : [];
    });
    const direct = options.find(choice => talentId(choice.item) === talentId(activity.item));
    if (direct) return direct;
    if (!options.length) return null;
    if (options.length === 1) return options[0];
    const result = await prompt(LOCAL("Form"), select("shape", LOCAL("Form"),
        options.map((choice, index) => [index, choice.item.name])));
    return result && options[Number(result.get("shape"))];
}

function ruleData(item, catalog) {
    return flags(item)?.destruction ?? flags(catalog.get(talentId(item) ?? "base"))?.destruction;
}

function augmentationOptions(item, catalog, indexes) {
    return (ruleData(item, catalog)?.augments ?? []).flatMap((augment, index) => {
        if (indexes && !indexes.includes(index)) return [];
        const summary = augment.text.split(/[.;]/)[0];
        const name = augment.label ?? (summary.length > 48 ? `${summary.slice(0, 48).replace(/\s+\S*$/, "")}…` : summary);
        return [{ ...augment, index, name }];
    });
}

function augmentChoice(group, option) {
    return { key: `${group}${option.index}`, name: option.name, cost: option.cost, description: option.text };
}

function formAugments(shape, chosen, catalog) {
    let indexes;
    switch (shape) {
        case "aura":
        case "sphere": indexes = [0, 1]; break;
        case "blade":
        case "leap":
        case "wall": break;
        case "tether": indexes = [0]; break;
        case "cloud": indexes = [1]; break;
        case "explosive-orb": indexes = [0, 1]; break;
        case "ray": indexes = [0]; break;
        default: indexes = []; break;
    }
    return augmentationOptions(chosen, catalog, indexes);
}

function putDamage(raw, data) {
    if (!raw.damage?.parts?.length) return;
    const { type, damageType, dice, level, proficient, typeAugments, adept } = data;
    let formula = `${dice}d8${data.adeptMin ? "min3" : ""}`;
    if (data.form === "blade") formula = `${blastTier(level)}d6`;
    if (type === "disintegrate") formula += ` + ${level}`;
    if (adept) formula += " + @spheres.mod";
    if (type === "shadow" && !typeAugments.includes(0)) formula = `floor((${formula}) / 2)`;
    raw.damage.parts[0].types = [damageType];
    raw.damage.parts[0].custom = { enabled: true, formula };
    // Scorching damage is resolved separately so only that amount ignores damage traits.
    if (type === "scorching") data.scorching = proficient;
}

function adjustShape(raw, data) {
    const { form, shapeAugments, level, proficient } = data;
    if (["aura", "sphere"].includes(form) && shapeAugments.includes(0)) {
        raw.duration = { ...raw.duration, units: "minute", value: "1", concentration: true };
    }
    if ((["aura", "sphere", "blade"].includes(form) && shapeAugments.includes(1))
        || (form === "cloud" && shapeAugments.includes(1)) || (form === "tether" && shapeAugments.includes(0))
        || (form === "wall" && shapeAugments.includes(4))) raw.duration.concentration = false;
    const area = raw.target.template;
    if (form === "sphere") Object.assign(area, { type: "sphere", size: "2.5" });
    if (form === "leap" && shapeAugments.includes(0)) area.size = raw.range.value;
    if (form === "cloud") {
        area.size = String(15 + (level >= 11 ? 5 : 0) + (level >= 17 ? 5 : 0));
        area.height = level >= 11 ? "20" : "15";
    }
    if (form === "wall") {
        if (shapeAugments.includes(0)) area.type = "sphere";
        if (shapeAugments.includes(1)) area.size = String(5 + 5 * blastTier(level));
        area.count = area.type === "sphere" ? "1" : String(2 ** (blastTier(level) - 1 + Number(shapeAugments.includes(2))));
    }
    if (form === "sculpt" && data.calamity) {
        if (area.type === "line") area.size = "500";
        else if (area.type === "cone") area.size = "90";
        else {
            area.size = "30";
            Object.assign(raw.range, { value: null, units: "self" });
        }
    }
    if (data.melee && raw.attack) raw.attack.type.value = "melee";
    if (form === "blade" && data.bonusAction) raw.activation.type = "bonus";
    if (form === "blade" && shapeAugments.includes(0)) raw.target.affects.count = String(1 + proficient);
    if (form === "explosive-orb" && shapeAugments.includes(0)) {
        raw.duration = { ...raw.duration, units: shapeAugments.includes(1) ? "hour" : "minute",
            value: shapeAugments.includes(1) ? "8" : "1" };
    }
    raw.target.prompt = Boolean(area.type);
}

function prepareOnly(raw, data) {
    return raw.duration.units !== "inst" && (PREPARE_ONLY.has(data.form)
        || data.form === "explosive-orb" && data.shapeAugments.includes(0));
}

function utility(raw, keepTemplate = true) {
    raw.type = "utility";
    delete raw.damage;
    delete raw.save;
    delete raw.attack;
    raw.roll = { formula: "", name: "", prompt: false, visible: false };
    if (!keepTemplate) {
        raw.target.template.type = "";
        raw.target.prompt = false;
    }
}

function makeActivity(item, raw, data, cost) {
    raw.consumption.targets = raw.consumption.targets.filter(t => t.type !== "attribute"
        || ![POINTS, TEMPORARY_POINTS].includes(t.target));
    const temporary = Math.min(cost, temporaryPoints(item.actor));
    for (const [target, value] of [[TEMPORARY_POINTS, temporary], [POINTS, cost - temporary]]) {
        if (value) raw.consumption.targets.push({
            type: "attribute", target, value: String(value), scaling: { mode: "", formula: "" }
        });
    }
    const source = item.toObject();
    // A synthetic embedded item can be recovered from the chat card by dnd5e.
    // Its ID must differ from the real item so the configured data wins on lookup.
    source._id = foundry.utils.randomID();
    if (!data.nonmagical && raw.damage?.parts?.length) {
        source.system.properties = [...new Set([...(source.system.properties ?? []), "mgc"])];
    }
    source.system.activities = { [raw._id]: raw };
    source.flags[MODULE_ID][FLAG] = data;
    return new Item.implementation(source, { parent: item.actor }).system.activities.get(raw._id);
}

async function cast(activity, usage, dialog, message) {
    const actor = activity.actor;
    const originalId = talentId(activity.item);
    const catalog = await getCatalog();
    const owned = new Map([...actor.items].filter(item => flags(item)?.sphere === "destruction")
        .map(item => [talentId(item) ?? "base", item]));
    if (!owned.has("base")) return ui.notifications.warn(LOCAL("NeedSphere"));
    if (originalId === "extra-blast-type") return grantTypes(activity.item, owned, catalog);
    const energy = originalId === "energy-weapon";
    if (!energy && ![...owned.values()].some(item => flags(item).kind === "blast-shape" && !flags(item).advanced)) {
        const initialShape = await learnInitialTalent(actor, catalog, "blast-shape", "InitialShape");
        if (!initialShape) return;
        owned.set(talentId(initialShape), initialShape);
    }
    const form = energy ? { item: activity.item, activity: [...(catalog.get(originalId) ?? activity.item).system.activities][0] }
        : await chooseForm(activity, owned, catalog);
    if (!form) return;

    let typeOptions = [...owned].filter(([id]) => BLAST_TYPES[id]);
    if (!typeOptions.length) {
        const initial = await learnInitialTalent(actor, catalog, "blast-type", "InitialType");
        if (!initial) return;
        owned.set(talentId(initial), initial);
        typeOptions = [[talentId(initial), initial]];
    }
    if (!typeOptions.length) return ui.notifications.warn(LOCAL("NeedType"));
    const type = BLAST_TYPES[originalId] ? originalId : typeOptions.length === 1 ? typeOptions[0][0]
        : (await prompt(LOCAL("Type"), select("type", LOCAL("Type"), typeOptions.map(([id, item]) => [id, item.name]))))?.get("type");
    if (!type) return;

    const typeItem = owned.get(type);
    const shape = talentId(form.item);
    const actorData = actor.system.spheres;
    const level = actorData.casterLevel;
    const prof = actor.system.attributes.prof;
    const baseCost = spellCost(form.activity);
    const requiredCost = baseCost + Number(type === "disintegrate" && !energy);
    const maxSpend = actorData.spellPoints.maxSpend;
    const nature = ruleData(typeItem, catalog)?.nature;
    const adept = owned.get("blaster-adept");
    const [types] = BLAST_TYPES[type];
    const availableTargets = [...game.user.targets].filter(token => token.actor);
    const selectable = owned.has("selective-blast") && form.activity.duration.units === "inst";
    const weapons = [...actor.items].filter(item => item.type === "weapon" && !flags(item)?.energyWeapon
        && (energy ? item.system.prof?.hasProficiency : item.system.attackType !== "ranged"));
    if (energy && !weapons.length) return ui.notifications.warn(LOCAL("NeedWeapon"));
    const shapeOptions = energy ? augmentationOptions(form.item, catalog) : formAugments(shape, form.item, catalog);
    const allShapeAugments = augmentationOptions(form.item, catalog);
    const variants = (form.variants ?? []).map(activity => {
        const [covered = 0] = activityFlags(activity)?.covered ?? [];
        const index = covered - 1;
        return {
            key: `variant-${activity.id}`, name: activity.name, activity, exclusive: "area",
            cost: spellCost(activity) - baseCost, index, description: allShapeAugments[index]?.text
        };
    });
    const typeAugments = type === "disintegrate" || energy ? [] : augmentationOptions(typeItem, catalog);
    const talentOption = (key, id, index, name = owned.get(id).name) => {
        const augment = augmentationOptions(owned.get(id), catalog).find(option => option.index === index);
        return { key, name, cost: augment?.cost ?? 1, description: augment?.text };
    };
    const groups = [
        {
            label: LOCAL("CastOptions"),
            choices: [
                !energy && shape !== "blade" && talentOption("empower", "base", 0, LOCAL("Empower")),
                ["ray", "tether"].includes(shape) && { key: "melee", name: LOCAL("Melee") },
                shape === "blade" && { key: "bonus", name: LOCAL("Bonus") }
            ].filter(Boolean)
        },
        { label: form.item.name, choices: [...variants, ...shapeOptions.map(option => augmentChoice("shape", option))] },
        {
            label: typeItem.name,
            choices: [
                ...typeAugments.map(option => augmentChoice("type", option)),
                ...(!energy && nature ? [{ key: "nature", name: LOCAL("Nature"), description: nature }] : [])
            ]
        },
        {
            label: LOCAL("OtherTalents"),
            choices: [
                shape === "sculpt" && owned.has("calamity") && level >= 11 && talentOption("calamity", "calamity", 0),
                !energy && owned.has("penetrating-blast") && level >= 5 && talentOption("penetrating", "penetrating-blast", 0),
                owned.has("guided-strike") && form.activity.type === "attack" && talentOption("guided", "guided-strike", 0),
                !energy && adept && { key: "adept", name: LOCAL("Adept"), description: ruleData(adept, catalog)?.description },
                !energy && adept && talentOption("adeptMin", "blaster-adept", 0, LOCAL("AdeptMin")),
                selectable && availableTargets.length && talentOption("selective", "selective-blast", 1, LOCAL("Selective"))
            ].filter(Boolean)
        },
        {
            label: LOCAL("Weapon"),
            choices: shape === "blade" ? weapons.map((item, index) => ({ key: `weapon${index}`, name: item.name })) : []
        },
        {
            label: LOCAL("Exclude"),
            choices: selectable ? availableTargets.map((token, index) => ({ key: `exclude${index}`, name: token.name })) : []
        }
    ];
    const content = [
        `<p><strong>${escape(typeItem.name)}</strong> · ${escape(LOCAL("Points"))}
            <span class="sop-option-cost" aria-live="polite">${requiredCost} / ${maxSpend}</span></p>`,
        Array.isArray(types) && select("damage", LOCAL("DamageType"), types.map(id => [id, damageLabel(id)])),
        type === "chromatic" && select("damage", LOCAL("ChromaticChoice"), CHROMATIC_CHOICE.map(id => [id, damageLabel(id)])),
        energy && select("weapon", LOCAL("Weapon"), weapons.map(item => [item.id, item.name])),
        type === "hindering" && select("ability", LOCAL("HinderedAbility"),
            Object.entries(CONFIG.DND5E.abilities).map(([id, entry]) => [id, game.i18n.localize(entry.label)]))
    ].filter(Boolean).join("");
    const inputs = await prompt(form.activity.name, content, { groups, cost: requiredCost, limit: maxSpend });
    if (!inputs) return;

    const variant = variants.find(option => inputs.has(option.key));
    const chosenActivity = variant?.activity ?? form.activity;
    const raw = chosenActivity.toObject();
    const shapePicked = shapeOptions.filter(option => inputs.has(`shape${option.index}`));
    const shapeAugments = shapePicked.map(option => option.index);
    if (variant && variant.index >= 0) shapeAugments.push(variant.index);
    const typePicked = typeAugments.filter(option => inputs.has(`type${option.index}`));
    const boundWeapons = weapons.filter((_item, index) => inputs.has(`weapon${index}`));
    if (shape === "blade" && boundWeapons.length > (inputs.has("shape0") ? prof + 1 : 1)) {
        return ui.notifications.warn(LOCAL("TooManyWeapons"));
    }
    const empowered = inputs.has("empower");
    const excluded = availableTargets.filter((_token, index) => inputs.has(`exclude${index}`));
    if (excluded.length > (inputs.has("selective") ? prof : 1)) return ui.notifications.warn(LOCAL("TooManyExcluded"));
    if (["aura", "sphere", "explosive-orb"].includes(shape) && inputs.has("shape1") && !inputs.has("shape0")) {
        return ui.notifications.warn(LOCAL("InvalidCombination"));
    }
    if (type === "disintegrate" && level < 5) return ui.notifications.warn(LOCAL("Level"));
    const cost = groups.flatMap(group => group.choices).reduce((sum, option) =>
        sum + (inputs.has(option.key) ? option.cost ?? 0 : 0), requiredCost);
    if (cost > actorData.spellPoints.maxSpend) return ui.notifications.warn(game.i18n.format("SOP.Warning.MaxSpend", {
        cost, max: actorData.spellPoints.maxSpend
    }));
    if (cost > actorData.spellPoints.value + temporaryPoints(actor)) return ui.notifications.warn(LOCAL("NotEnough"));

    let damageType = Array.isArray(types) ? inputs.get("damage") : types;
    if (type === "chromatic") {
        const roll = await new Roll("1d6").evaluate();
        const augmented = inputs.has("type0");
        damageType = augmented ? CHROMATIC_AUGMENTED[roll.total - 1] ?? inputs.get("damage") : CHROMATIC_TYPES[roll.total - 1];
        await roll.toMessage({ flavor: `${escape(typeItem.name)} · ${escape(damageLabel(damageType))}`,
            speaker: ChatMessage.getSpeaker({ actor }) });
    }
    const data = {
        type, damageType, level, proficient: prof, dice: damageDice(level, empowered), form: shape,
        cost, empowered, dc: actorData.dc, guid: foundry.utils.randomID(), actor: actor.uuid,
        typeAugments: typePicked.map(option => option.index), shapeAugments,
        typeName: typeItem.name, shapeName: form.item.name,
        description: ruleData(typeItem, catalog)?.description ?? "",
        selectedText: [...typePicked, ...shapePicked, ...(type === "disintegrate" ? augmentationOptions(typeItem, catalog) : [])]
            .map(option => option.text).concat(variant?.description ?? [], inputs.has("nature") && nature ? [nature] : []),
        shapeText: ruleData(form.item, catalog)?.description ?? "",
        calamity: inputs.has("calamity"), penetrating: inputs.has("penetrating"), guided: inputs.has("guided"),
        adept: inputs.has("adept"), adeptMin: inputs.has("adeptMin"), melee: inputs.has("melee"),
        bonusAction: inputs.has("bonus"), nonmagical: type === "physical" || inputs.has("nature"),
        excluded: excluded.map(token => token.actor.uuid),
        initialTargets: availableTargets.filter(token => !excluded.includes(token)).map(token => token.actor.uuid),
        initialTokens: availableTargets.filter(token => !excluded.includes(token)).map(token => token.document?.uuid),
        sourceId: form.item.id, sourceActivity: chosenActivity.id, hinderedAbility: inputs.get("ability"),
        worldTime: game.time.worldTime,
        combat: game.combat?.id ?? null, round: game.combat?.round ?? null, turn: game.combat?.turn ?? null
    };
    if (owned.has("epicenter")) data.excluded.push(actor.uuid);
    if (raw.save?.ability.includes("dex")) raw.save.ability = [BLAST_TYPES[type][1] ?? "dex"];
    if (raw.save) {
        raw.save.dc = { calculation: "", formula: String(data.dc) };
        raw.damage.onSave = cost ? "half" : "none";
    }
    adjustShape(raw, data);
    if (energy && inputs.has("shape1")) raw.duration.concentration = false;
    putDamage(raw, data);
    data.resolution = foundry.utils.deepClone(raw);
    data.duration = raw.duration;
    if (prepareOnly(raw, data)) utility(raw, !(shape === "explosive-orb" || shape === "blade"));
    const configured = makeActivity(form.item, raw, data, cost);
    const used = await configured.use({ event: usage.event, subsequentActions: false }, { configure: dialog.configure }, message);
    if (used && energy) await createEnergyWeapon(actor, actor.items.get(inputs.get("weapon")), data, used);
    if (used && shape === "blade") await bindBlade(boundWeapons, data, used);
    return used;
}

async function grantTypes(source, owned, catalog) {
    const actor = source.actor;
    const key = `flags.${MODULE_ID}.extraBlastTypes`;
    if (source.getFlag(MODULE_ID, "extraBlastTypes")) return ui.notifications.warn(LOCAL("AlreadyGranted"));
    const choices = [...catalog].filter(([id, item]) => BLAST_TYPES[id] && !owned.has(id) && !flags(item).advanced)
        .map(([id, item]) => [id, item.name]);
    if (choices.length < 3) return ui.notifications.warn(LOCAL("FewTypes"));
    const inputs = await prompt(source.name, `<p>${escape(LOCAL("ChooseThree"))}</p>`, {
        label: LOCAL("Type"),
        groups: [{ label: LOCAL("Type"), choices: choices.map(([id, name]) => ({ key: `grant-${id}`, name })) }]
    });
    if (!inputs) return;
    const selected = choices.filter(([id]) => inputs.has(`grant-${id}`)).map(([id]) => id);
    if (selected.length !== 3) return ui.notifications.warn(LOCAL("ChooseThree"));
    const grants = selected.map(id => {
        const data = catalog.get(id).toObject();
        delete data._id;
        delete data.folder;
        return data;
    });
    const created = await actor.createEmbeddedDocuments("Item", grants);
    if (created.length === selected.length) await source.update({ [key]: selected });
}

async function learnInitialTalent(actor, catalog, kind, label) {
    const choices = [...catalog].filter(([, item]) => flags(item).kind === kind && !flags(item).advanced);
    if (!choices.length) return ui.notifications.warn(LOCAL("NeedType"));
    const result = await prompt(LOCAL(label), select("initial", LOCAL(label), choices.map(([id, item]) => [id, item.name])));
    const item = result && catalog.get(result.get("initial"));
    if (!item) return;
    const source = item.toObject();
    delete source._id;
    delete source.folder;
    const [created] = await actor.createEmbeddedDocuments("Item", [source]);
    return created;
}

function attachSnapshot(activity, message) {
    const data = flags(activity.item)?.[FLAG];
    if (!data) return;
    const metadata = message.data.flags.dnd5e;
    delete metadata.activity.uuid;
    delete metadata.item.uuid;
    metadata.item.data = activity.item.toObject();
    metadata.targets = metadata.targets?.filter(target => !data.excluded.includes(target.uuid));
    foundry.utils.setProperty(message.data, `flags.${MODULE_ID}.${FLAG}`, data);
}

async function followUp(message, data, { bonus = false, reaction = false } = {}) {
    const actor = await fromUuid(data.actor);
    const source = actor?.items.get(data.sourceId);
    if (!actor?.isOwner || !source) return;
    const once = data.form === "explosive-orb";
    if (once && (!message.isOwner || message.getFlag(MODULE_ID, "detonated"))) return;
    const raw = foundry.utils.deepClone(data.resolution);
    let followUpCost = 0;
    let chain;
    if (data.form === "tether" && data.initialTargets.length
        && ![...game.user.targets].some(token => data.initialTargets.includes(token.actor?.uuid))) {
        return ui.notifications.warn(LOCAL("TetherTarget"));
    }
    if (data.form === "chain-blast") {
        if (!message.isOwner) return;
        const previous = message.getFlag(MODULE_ID, "chain");
        const targets = previous?.targets ?? data.initialTargets;
        const next = [...game.user.targets].filter(token => token.actor && !targets.includes(token.actor.uuid));
        if (next.length !== 1 || game.user.targets.size !== 1
            || targets.length > data.proficient) return ui.notifications.warn(LOCAL("ChainTarget"));
        if (data.combat && (game.combat?.id !== data.combat || game.combat.round !== data.round)) {
            return ui.notifications.warn(LOCAL("Expired"));
        }
        const previousToken = fromUuidSync(previous?.token ?? data.initialTokens[0], { strict: false })?.object;
        const casterToken = actor.getActiveTokens()?.find(token => token.document.parent === next[0].document.parent);
        if ([previousToken, casterToken].some(token => outsideRange(token, next[0], 30))) {
            return ui.notifications.warn(LOCAL("ChainRange"));
        }
        const lastCard = previous ? game.messages.get(previous.lastCard) : message;
        const lastTarget = targets.at(-1);
        const save = lastCard?.getAssociatedRolls("save").filter(roll => roll.getAssociatedActor()?.uuid === lastTarget).at(-1);
        if (!lastTarget || !save?.rolls[0] || save.rolls[0].total >= data.dc) {
            return ui.notifications.warn(LOCAL("ChainSave"));
        }
        followUpCost = previous ? 0 : 1;
        const total = data.cost + 1;
        if (total > actor.system.spheres.spellPoints.maxSpend) return ui.notifications.warn(game.i18n.format("SOP.Warning.MaxSpend", {
            cost: total, max: actor.system.spheres.spellPoints.maxSpend
        }));
        chain = { targets: [...targets, next[0].actor.uuid], token: next[0].document.uuid };
        data = { ...data, cost: total };
        raw.damage.onSave = "half";
    }
    if (message.getFlag(MODULE_ID, "released")) {
        data = { ...data, cost: data.cost + 2 };
        if (raw.type === "save") raw.damage.onSave = "half";
    }
    if (!raw.damage?.parts?.length && data.form !== "blade") return;
    raw.activation.type = bonus ? "bonus" : reaction ? "reaction" : "";
    raw.duration = { value: "", units: "inst", concentration: false, special: "", override: false };
    raw.target.prompt = false;
    if (!["explosive-orb", "aura"].includes(data.form)) raw.target.template.type = "";
    if (data.form === "tether" && raw.type === "attack") {
        raw.type = "save";
        delete raw.attack;
        raw.save = { ability: [BLAST_TYPES[data.type][1] ?? "dex"], dc: { calculation: "", formula: String(data.dc) } };
        raw.damage = { parts: raw.damage.parts, onSave: data.cost ? "half" : "none" };
    }
    if (data.form === "blade" && bonus) {
        utility(raw, false);
        raw.name = LOCAL("Rider");
    } else if (data.form === "blade") {
        raw.type = "damage";
        raw.damage = { critical: { allow: false, bonus: "" }, parts: [{
            number: blastTier(data.level), denomination: 6, bonus: "", types: [data.damageType],
            custom: { enabled: false, formula: "" }, scaling: { mode: "", number: null, formula: "" }
        }] };
        raw.name = LOCAL("BladeCritical");
    }
    const activity = makeActivity(source, raw, { ...data, followUp: true }, followUpCost);
    const results = await activity.use({ subsequentActions: false }, {}, {
        ...(message.blind ? { rollMode: "blindroll" } : {}),
        data: { whisper: [...(message.whisper ?? [])], blind: Boolean(message.blind) }
    });
    if (results && once) await message.setFlag(MODULE_ID, "detonated", true);
    if (results?.message?.id && chain) await message.setFlag(MODULE_ID, "chain", { ...chain, lastCard: results.message.id });
    return results;
}

function outsideRange(origin, target, feet) {
    if (!origin?.center || !target?.center || origin.document.parent !== target.document.parent) return false;
    if (!["ft", "feet", "футы", "фт"].includes(canvas.scene?.grid.units?.toLowerCase())) return false;
    return (canvas.grid.measurePath([origin.center, target.center]).distance ?? 0) > feet;
}

function canRelease(data) {
    return ["aura", "blade", "cloud", "energy-weapon", "sphere", "tether", "wall"].includes(data.form);
}

async function endConcentration(message, data, caster) {
    const concentration = message.system?.concentration;
    if (!message.isOwner || !concentration || !caster.effects.has(concentration)) return;
    if (data.cost + 2 > caster.system.spheres.spellPoints.maxSpend) {
        return ui.notifications.warn(game.i18n.format("SOP.Warning.MaxSpend", {
            cost: data.cost + 2, max: caster.system.spheres.spellPoints.maxSpend
        }));
    }
    if (data.combat && (game.combat?.id !== data.combat || game.combat.combatant?.actor?.uuid !== caster.uuid)) {
        return ui.notifications.warn(LOCAL("OwnTurn"));
    }
    const item = caster.items.get(data.sourceId);
    if (!item) return;
    const raw = foundry.utils.deepClone(data.resolution);
    utility(raw, false);
    raw.name = LOCAL("ReleaseConcentration");
    raw.activation.type = "";
    raw.duration = { value: "", units: "inst", concentration: false, special: "", override: false };
    const activity = makeActivity(item, raw, { ...data, followUp: true }, 2);
    const results = await activity.use({ subsequentActions: false }, {}, { create: false });
    if (!results) return;
    await message.setFlag(MODULE_ID, "released", true);
    for (const weapon of caster.items) {
        const path = flags(weapon)?.energyWeapon?.cast === data.guid ? "energyWeapon" : "destructionBlade";
        const state = flags(weapon)?.[path];
        if (state?.cast === data.guid) await weapon.setFlag(MODULE_ID, path, { ...state, concentration: null });
    }
    await caster.endConcentration(concentration);
}

export function registerDestruction() {
    Hooks.on("dnd5e.preUseActivity", (activity, usage, dialog, message) => {
        if (flags(activity.item)?.[FLAG]) {
            attachSnapshot(activity, message);
            return;
        }
        if (!activity.actor?.system.spheres || flags(activity.item)?.sphere !== "destruction" || usage.consume === false) return;
        const actor = activity.actor;
        if (CASTING.has(actor.uuid)) return false;
        CASTING.add(actor.uuid);
        const messageOptions = { create: message.create, rollMode: message.rollMode };
        cast(activity, usage, dialog, messageOptions).catch(error =>
            Hooks.onError("Spheres of Power | Destruction", error, { log: "error", notify: "error" }))
            .finally(() => CASTING.delete(actor.uuid));
        return false;
    });
    registerDestructionResolution({
        moduleId: MODULE_ID, flag: FLAG, followUp, repeatable: REPEATABLE, release: canRelease, endConcentration
    });
    registerDestructionWeapons();
}
