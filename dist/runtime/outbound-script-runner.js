/**
 * 叙忆 `outbound-messages` 隔离沙箱执行器（Node `node:vm`）：
 * - 在提示词组装完成之后、发送给上游模型 API 之前运行（同时也接入 0-token 提示词预览镜）；
 * - 允许任意预设作者以纯函数方式编写自己的 NoAss / ChatSquash / 尾部破限包装逻辑，
 *   无需寄生 SillyTavern DOM 或依赖第三方扩展；
 * - 零文件系统/网络/进程权限，单脚本硬限时 200ms，返回结构不合法或抛错时自动回退上一版 messages。
 */
import vm from 'node:vm';
const VALID_ROLES = new Set(['system', 'user', 'assistant']);
function cloneMessages(list) {
    return list.map((m) => ({ role: m.role, content: String(m.content ?? '') }));
}
function validateMessages(raw) {
    if (!Array.isArray(raw) || raw.length === 0)
        return null;
    const out = [];
    for (const item of raw) {
        if (!item || typeof item !== 'object')
            return null;
        const role = String(item.role || '').trim().toLowerCase();
        if (!VALID_ROLES.has(role))
            return null;
        const content = item.content;
        if (typeof content !== 'string')
            return null;
        out.push({ role: role, content });
    }
    return out;
}
function safeCloneJson(obj, fallback) {
    try {
        return JSON.parse(JSON.stringify(obj));
    }
    catch {
        return fallback;
    }
}
export function runOutboundMessageScripts(scripts, ctx, timeoutMs = 200) {
    let curMessages = cloneMessages(ctx.messages);
    let customStop;
    const appliedScripts = [];
    const errors = [];
    for (const sc of scripts || []) {
        if (!sc.enabled || sc.hook !== 'outbound-messages' || !sc.code.trim())
            continue;
        try {
            const inputCtx = {
                messages: cloneMessages(curMessages),
                model: String(ctx.model || ''),
                presetName: String(ctx.presetName || ''),
                user: String(ctx.user || '玩家'),
                char: String(ctx.char || '角色'),
                tier: Number(ctx.tier ?? 1),
                vars: safeCloneJson(ctx.vars || {}, {}),
                sampling: safeCloneJson(ctx.sampling || {}, {}),
            };
            const sandbox = vm.createContext({
                __input: inputCtx,
                Math,
                Date,
                JSON,
                RegExp,
                Array,
                Object,
                String,
                Number,
                Boolean,
                Map,
                Set,
                console: {
                    log: () => { },
                    warn: () => { },
                    error: () => { },
                },
            }, {
                name: `narramem-outbound:${sc.name.slice(0, 32)}`,
                codeGeneration: { strings: false, wasm: false },
            });
            const wrappedSource = `(function () {\n${sc.code}\nif (typeof transform === 'function') {\n  return transform(__input);\n}\nreturn __input.messages;\n})();`;
            const script = new vm.Script(wrappedSource, { filename: `${sc.id}.js` });
            const returned = script.runInContext(sandbox, { timeout: timeoutMs });
            let nextMessages = null;
            let nextStop;
            if (Array.isArray(returned)) {
                nextMessages = validateMessages(returned);
            }
            else if (returned && typeof returned === 'object') {
                nextMessages = validateMessages(returned.messages);
                if (Array.isArray(returned.stop)) {
                    nextStop = returned.stop
                        .map((x) => String(x || ''))
                        .filter((s) => s.length > 0)
                        .slice(0, 8);
                }
            }
            if (!nextMessages) {
                errors.push({
                    name: sc.name,
                    error: 'transform(ctx) 必须返回非空的 messages 数组（每项含合法 role 与字符串 content）或 { messages, stop }',
                });
                continue;
            }
            curMessages = nextMessages;
            if (nextStop && nextStop.length > 0)
                customStop = nextStop;
            appliedScripts.push(sc.name);
        }
        catch (err) {
            errors.push({ name: sc.name, error: err?.message || String(err) });
        }
    }
    return {
        messages: curMessages,
        ...(customStop ? { stop: customStop } : {}),
        appliedScripts,
        errors,
    };
}
//# sourceMappingURL=outbound-script-runner.js.map