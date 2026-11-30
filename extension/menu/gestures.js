/*
 * Compatibilidade dos gestos de rolagem entre gerações do Clutter.
 *
 * Até o Clutter 48 existiam as ClutterActions (PanAction, ClickAction). Da 49
 * em diante viraram ClutterGestures e PanAction deixou de existir: na 51
 * Clutter.PanAction é undefined, e o menu morria ao construir a lista de
 * categorias (TypeError: (intermediate value).PanAction is not a constructor).
 *
 * A escolha é por detecção de recurso, não por versão, e o callback recebe só
 * o deslocamento vertical em pixels — o que os dois modelos têm em comum depois
 * de normalizados. Mesmo padrão usado no Pad2PS Dock Beta (createAction).
 */

import Clutter from 'gi://Clutter';

/**
 * O enum de pressionar-longo (Clutter.LongPressState) saiu junto com as
 * ClutterActions. Com o LongPressGesture só existe o reconhecimento, que
 * equivale ao ACTIVATE; QUERY fica null e nunca casa.
 */
export const LongPressState = {
    QUERY: Clutter.LongPressState?.QUERY ?? null,
    ACTIVATE: Clutter.LongPressState?.ACTIVATE ?? 'activate',
};

/**
 * Substitui o Clutter.ClickAction (clique, pressionar-longo e 'pressed').
 *
 * Na Clutter 49+ o clique virou Clutter.ClickGesture, que emite 'recognize' em
 * vez de 'clicked' e não tem release(); o pressionar-longo virou um
 * Clutter.LongPressGesture separado. O objeto devolvido mantém a superfície que
 * o menu usa: release(), pressed e get_button().
 */
export function createClick(actor, {enabled = true, onClick, onLongPress, onPressed} = {}) {
    if (Clutter.ClickAction) {
        const action = new Clutter.ClickAction({enabled});

        if (onClick)
            action.connect('clicked', onClick);
        if (onLongPress)
            action.connect('long-press', onLongPress);
        if (onPressed)
            action.connect('notify::pressed', onPressed);

        actor.add_action(action);

        return action;
    }

    const gesture = new Clutter.ClickGesture();

    if (enabled) {
        if (onClick)
            gesture.connect('recognize', () => onClick(gesture));
        if (onPressed)
            gesture.connect('notify::pressed', () => onPressed());

        if (onLongPress) {
            const longPress = new Clutter.LongPressGesture();
            longPress.connect('recognize', () =>
                onLongPress(gesture, actor, LongPressState.ACTIVATE));
            actor.add_action(longPress);
        }
    }

    actor.add_action(gesture);

    return {
        gesture,
        get pressed() {
            return gesture.get_pressed();
        },
        get_button() {
            return gesture.get_button();
        },
        // ClickAction.release() cancelava o clique em curso; no gesto não há
        // equivalente necessário (o Pad2PS Dock Beta também o dispensa na 49+).
        release() {},
    };
}

/**
 * Liga a rolagem por arrasto num ator.
 *
 * @param {Clutter.Actor} actor ator que recebe o gesto
 * @param {(dy: number) => void} onPan deslocamento vertical, em pixels
 * @returns {Clutter.Action} a ação ou gesto adicionado ao ator
 */
export function createPanScroll(actor, onPan) {
    const isAction = !!Clutter.PanAction;
    const action = isAction
        ? new Clutter.PanAction({interpolate: true})
        : new Clutter.PanGesture();

    const onPanSignal = () => {
        const dy = action.get_delta
            ? action.get_delta().get_y()
            : action.get_motion_delta(0)[2];
        onPan(dy);
    };

    // PanAction emite 'pan'; PanGesture emite 'pan-update'.
    action.connect(isAction ? 'pan' : 'pan-update', onPanSignal);

    actor.add_action(action);

    return action;
}
