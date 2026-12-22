import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PROFILE_PHOTO_FOLDER, _setProfilePhotoStore, deleteKeptPhoto, profilePhotoName, saveProfilePhotoFile } from '../services/profilePhotos.js';

test('her photo\'s name in Cloudinary: her employee id, the time and a random part — never her name, never the same twice', () => {
  const at = new Date('2026-12-21T04:45:09.123Z');
  const a = profilePhotoName('64b000000000000000000001', at);
  assert.match(a, /^artist_64b000000000000000000001_20261221044509_[a-f0-9]{6}$/);
  assert.notEqual(profilePhotoName('64b000000000000000000001', at), a);
  assert.match(profilePhotoName({ toString: () => '../x y' }, at), /^artist_xy_20261221044509_[a-f0-9]{6}$/);
  assert.equal(PROFILE_PHOTO_FOLDER, 'team_n_profile_photos');
});

test('saving and removing go to the store a test puts in Cloudinary\'s place; a refused removal is tried again later', async () => {
  const removed = [];
  _setProfilePhotoStore({
    save: async (src, { name }) => ({ url: `https://res.cloudinary.com/t/image/upload/v1/team_n_profile_photos/${name}.jpg`, publicId: `team_n_profile_photos/${name}` }),
    remove: async (id) => {
      if (id.endsWith('fail')) throw new Error('down');
      removed.push(id);
      return true;
    },
  });
  try {
    const kept = await saveProfilePhotoFile(Buffer.from('x'), { name: 'artist_1' });
    assert.deepEqual(kept, { url: 'https://res.cloudinary.com/t/image/upload/v1/team_n_profile_photos/artist_1.jpg', publicId: 'team_n_profile_photos/artist_1' });
    assert.equal(await deleteKeptPhoto({ cloudinaryId: 'team_n_profile_photos/artist_1' }), true);
    assert.deepEqual(removed, ['team_n_profile_photos/artist_1']);
    assert.equal(await deleteKeptPhoto({ cloudinaryId: 'team_n_profile_photos/fail' }), false);
    assert.equal(await deleteKeptPhoto({}), true, 'no file at all: nothing to remove');
  } finally {
    _setProfilePhotoStore(null);
  }
});
