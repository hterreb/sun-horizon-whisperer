import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import DataSourcesDialog from '@/components/DataSourcesDialog';
import { STREAMS } from '@/utils/radioStreams';
import { LanguageContext } from '@/hooks/useLanguage';
import { translate } from '@/i18n';

// ROADMAP item 153: the credits and licences of every data source, and the privacy page.
const renderDialog = (onClose = vi.fn(), language: 'en' | 'fr' = 'en') => {
  render(
    <LanguageContext.Provider value={{ language, setLanguage: () => {}, t: (key, vars) => translate(language, key, vars) }}>
      <DataSourcesDialog onClose={onClose} />
    </LanguageContext.Provider>
  );
  return onClose;
};

describe('DataSourcesDialog (ROADMAP item 153)', () => {
  it('opens every link in a new tab, without the opener', () => {
    renderDialog();
    const links = screen.getAllByRole('link');
    expect(links.length).toBeGreaterThanOrEqual(15);
    for (const link of links) {
      expect(link).toHaveAttribute('target', '_blank');
      expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    }
  });

  it('names every radio station of the player, without a link', () => {
    renderDialog();
    for (const { name } of STREAMS) {
      expect(screen.getByText(name, { exact: false })).toBeInTheDocument();
      expect(screen.queryByRole('link', { name })).not.toBeInTheDocument();
    }
  });

  it('translates the labels and keeps the provider names', () => {
    renderDialog(vi.fn(), 'fr');
    expect(screen.getByRole('dialog', { name: 'Sources des données' })).toBeInTheDocument();
    expect(screen.getByText('Météo :')).toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: 'Open-Meteo' })).toHaveLength(2);
    expect(screen.getByRole('link', { name: 'Confidentialité' })).toHaveAttribute('href', '/privacy/');
  });

  it('closes on Escape and on a tap outside, not on a tap inside', () => {
    const onClose = renderDialog();
    fireEvent.click(screen.getByRole('dialog'));
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('dialog').parentElement!);
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  // ROADMAP item 16: the collection and the choices as a file, to move to another host or device.
  describe('export and import', () => {
    beforeEach(() => localStorage.clear());
    afterEach(() => localStorage.clear());
    // jsdom's Blob has no text(); browsers have it since 2020.
    Blob.prototype.text ??= function (this: Blob) {
      return new Promise<string>((resolve) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.readAsText(this);
      });
    };
    it('exports the saved data as a dated JSON file', async () => {
      localStorage.setItem('language', 'de');
      const blobs: Blob[] = [];
      URL.createObjectURL = vi.fn((blob: Blob) => { blobs.push(blob); return 'blob:backup'; });
      URL.revokeObjectURL = vi.fn();
      const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
        expect(this.href).toBe('blob:backup');
        expect(this.download).toMatch(/^sun-chaser-\d{4}-\d{2}-\d{2}\.json$/);
      });
      renderDialog();
      fireEvent.click(screen.getByRole('button', { name: 'Export' }));
      expect(click).toHaveBeenCalledTimes(1);
      expect(JSON.parse(await blobs[0].text()).data).toEqual({ language: 'de' });
      click.mockRestore();
    });

    it('says so when the chosen file is no Sun Chaser backup, and changes nothing', async () => {
      renderDialog();
      const file = new File(['{"app":"other"}'], 'other.json', { type: 'application/json' });
      fireEvent.change(screen.getByTestId('backup-file'), { target: { files: [file] } });
      expect(await screen.findByRole('alert')).toHaveTextContent('No Sun Chaser data found in this file.');
      expect(localStorage.length).toBe(0);
    });

    it('saves the data of a backup file', async () => {
      renderDialog();
      const file = new File([JSON.stringify({ app: 'sun-chaser', data: { language: 'it' } })], 'backup.json');
      fireEvent.change(screen.getByTestId('backup-file'), { target: { files: [file] } });
      await waitFor(() => expect(localStorage.getItem('language')).toBe('it'));
      expect(screen.queryByRole('alert')).toBeNull();
    });
  });
});
