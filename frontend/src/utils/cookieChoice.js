import { useSyncExternalStore } from 'react';

const key = 'store-cookie-choice';
const changeEvent = 'store-cookie-choice-changed';
let currentChoice = null;

function subscribe(callback) {
    window.addEventListener(changeEvent, callback);
    window.addEventListener('storage', callback);
    return () => {
        window.removeEventListener(changeEvent, callback);
        window.removeEventListener('storage', callback);
    };
}

function readChoice() {
    try {
        return window.localStorage.getItem(key);
    } catch {
        return currentChoice;
    }
}

export function useCookieChoice() {
    return useSyncExternalStore(subscribe, readChoice, () => null);
}

export function saveCookieChoice(choice) {
    currentChoice = choice;
    try {
        window.localStorage.setItem(key, choice);
        if (choice === 'essential') window.localStorage.removeItem('store-visit-count');
    } catch { /* The choice still applies for the current page. */ }
    window.dispatchEvent(new Event(changeEvent));
}

export function openCookieSettings() {
    window.dispatchEvent(new Event('store-cookie-settings'));
}
