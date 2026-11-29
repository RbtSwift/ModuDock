export class ArcMenuManager {
    static #extension = null;

    static init(extension) {
        if (ArcMenuManager.#extension)
            throw new Error('ArcMenuManager is already initialized');
        ArcMenuManager.#extension = extension;
    }

    static destroy() {
        ArcMenuManager.#extension = null;
    }

    static get extension() {
        if (!ArcMenuManager.#extension)
            throw new Error('ArcMenuManager accessed while not initialized');
        return ArcMenuManager.#extension;
    }

    static get settings() {
        return ArcMenuManager.extension.settings;
    }

    static get menuControllers() {
        return ArcMenuManager.extension.menuControllers;
    }
}
