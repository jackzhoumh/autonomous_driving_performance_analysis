import React from 'react';
import ReactDOM from 'react-dom';
import * as client from 'react-dom/client';
import * as jsx from 'react/jsx-runtime';

/** The authorized workspace and the separate unlock root use one React instance. */
export const reactRuntime = Object.freeze({react: React, dom: ReactDOM, client, jsx});
