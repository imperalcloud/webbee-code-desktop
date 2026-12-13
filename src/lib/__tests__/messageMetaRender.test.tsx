import { describe, expect, it } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MessageMetaRow, readMessageMeta } from '../../components/MessageMetaRow';

describe('the message id is in the hover line', () => {
  it('renders #tail for a plain message with only an id', () => {
    const html = renderToStaticMarkup(
      React.createElement(MessageMetaRow, { meta: readMessageMeta({ id: 'abc1ad1f3' }, 'abc1ad1f3'), isRu: true, inline: true })
    );
    expect(html).toContain('#1ad1f3');
  });
});
