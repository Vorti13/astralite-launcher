'use strict';
const { contextBridge, ipcRenderer } = require('electron');

const CALLS = ['state', 'selectVariant', 'setRam', 'login', 'cancelLogin', 'logout', 'play', 'ping', 'news', 'openFolder', 'installUpdate'];
const EVENTS = ['progress', 'login-code', 'game', 'update'];

const api = {
  on(channel, callback) {
    if (EVENTS.includes(channel)) ipcRenderer.on(channel, (event, data) => callback(data));
  },
};
for (const name of CALLS) {
  api[name] = async (...args) => {
    const { value, error } = await ipcRenderer.invoke(name, ...args);
    if (error) throw new Error(error);
    return value;
  };
}
contextBridge.exposeInMainWorld('launcher', api);
