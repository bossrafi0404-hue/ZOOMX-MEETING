import React, { useRef, useState } from 'react';
import { Camera, Check, KeyRound, LogOut, Trash2, UserCheck } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { resizeAvatarToDataUrl } from '../lib/api';
import { Avatar } from './Avatar';

interface ProfileViewProps {
  onOpenAuth: () => void;
}

export function ProfileView({ onOpenAuth }: ProfileViewProps) {
  const { user, updateProfile, changePassword, logout } = useAuth();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [displayName, setDisplayName] = useState(user?.name ?? '');
  const [profileStatus, setProfileStatus] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [savingProfile, setSavingProfile] = useState(false);

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [passwordStatus, setPasswordStatus] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [savingPassword, setSavingPassword] = useState(false);

  if (!user) {
    return (
      <div className="max-w-xl mx-auto py-16 px-4 text-center">
        <div className="rounded-2xl bg-[#0E1525] border border-white/10 p-8 space-y-4">
          <h2 className="text-xl font-semibold text-white">Sign in to manage your profile</h2>
          <p className="text-sm text-slate-400">
            Update your profile picture, display name, and account security settings.
          </p>
          <button
            type="button"
            onClick={onOpenAuth}
            className="px-5 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-sm font-medium text-white transition-colors cursor-pointer"
          >
            Sign In / Create Account
          </button>
        </div>
      </div>
    );
  }

  const handleAvatarUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setProfileStatus(null);
    setSavingProfile(true);
    try {
      const dataUrl = await resizeAvatarToDataUrl(file);
      await updateProfile({ avatarUrl: dataUrl });
      setProfileStatus({ type: 'ok', text: 'Profile picture updated.' });
    } catch (err) {
      setProfileStatus({
        type: 'err',
        text: err instanceof Error ? err.message : 'Failed to upload image.',
      });
    } finally {
      setSavingProfile(false);
      e.target.value = '';
    }
  };

  const handleRemoveAvatar = async () => {
    setProfileStatus(null);
    setSavingProfile(true);
    try {
      await updateProfile({ avatarUrl: null });
      setProfileStatus({ type: 'ok', text: 'Profile picture removed.' });
    } catch (err) {
      setProfileStatus({
        type: 'err',
        text: err instanceof Error ? err.message : 'Failed to remove avatar.',
      });
    } finally {
      setSavingProfile(false);
    }
  };

  const handleUpdateName = async (e: React.FormEvent) => {
    e.preventDefault();
    setProfileStatus(null);
    setSavingProfile(true);
    try {
      const updated = await updateProfile({ name: displayName });
      setDisplayName(updated.name);
      setProfileStatus({ type: 'ok', text: 'Username updated successfully.' });
    } catch (err) {
      setProfileStatus({
        type: 'err',
        text: err instanceof Error ? err.message : 'Failed to update username.',
      });
    } finally {
      setSavingProfile(false);
    }
  };

  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setPasswordStatus(null);
    if (newPassword !== confirmPassword) {
      setPasswordStatus({ type: 'err', text: 'New passwords do not match.' });
      return;
    }
    setSavingPassword(true);
    try {
      await changePassword(currentPassword, newPassword);
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setPasswordStatus({ type: 'ok', text: 'Password changed successfully.' });
    } catch (err) {
      setPasswordStatus({
        type: 'err',
        text: err instanceof Error ? err.message : 'Failed to change password.',
      });
    } finally {
      setSavingPassword(false);
    }
  };

  return (
    <div className="max-w-4xl mx-auto py-8 px-4 sm:px-6 space-y-8">
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-white/10 pb-6">
        <div>
          <h1 className="text-2xl font-semibold text-white">Account Profile</h1>
          <p className="text-sm text-slate-400 mt-1">
            Manage your ZOOMX MEETING identity, avatar, and password
          </p>
        </div>
        <button
          type="button"
          onClick={() => logout()}
          className="px-4 py-2 rounded-xl bg-[#162036] hover:bg-red-500/15 hover:text-red-300 border border-white/10 text-sm font-medium text-slate-200 flex items-center gap-2 transition-colors cursor-pointer"
        >
          <LogOut className="h-4 w-4" />
          <span>Sign Out</span>
        </button>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Identity & Avatar */}
        <section className="rounded-2xl bg-[#0E1525] border border-white/10 p-6 space-y-6">
          <div className="flex items-center gap-4">
            <Avatar name={user.name} avatarUrl={user.avatarUrl} size="xl" />
            <div className="space-y-2">
              <div className="text-base font-semibold text-white">{user.name}</div>
              <div className="text-xs text-slate-400">{user.email}</div>
              <div className="flex flex-wrap items-center gap-2 pt-1">
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  className="hidden"
                  onChange={handleAvatarUpload}
                />
                <button
                  type="button"
                  disabled={savingProfile}
                  onClick={() => fileInputRef.current?.click()}
                  className="px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-xs font-medium text-white flex items-center gap-1.5 transition-colors cursor-pointer"
                >
                  <Camera className="h-3.5 w-3.5" />
                  <span>Upload Photo</span>
                </button>
                {user.avatarUrl && (
                  <button
                    type="button"
                    disabled={savingProfile}
                    onClick={handleRemoveAvatar}
                    className="px-3 py-1.5 rounded-lg bg-[#162036] hover:bg-white/10 text-xs font-medium text-slate-300 flex items-center gap-1.5 transition-colors cursor-pointer"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    <span>Remove</span>
                  </button>
                )}
              </div>
            </div>
          </div>

          <form onSubmit={handleUpdateName} className="space-y-4 pt-4 border-t border-white/10">
            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1.5">
                Username / Display Name
              </label>
              <input
                type="text"
                required
                minLength={2}
                maxLength={64}
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                className="w-full rounded-xl bg-[#070B14] border border-white/10 px-4 py-2.5 text-sm text-white focus:outline-none focus:border-blue-500"
              />
            </div>

            {profileStatus && (
              <div
                className={`rounded-xl px-4 py-2.5 text-xs border ${
                  profileStatus.type === 'ok'
                    ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-200'
                    : 'bg-red-500/10 border-red-500/30 text-red-200'
                }`}
              >
                {profileStatus.text}
              </div>
            )}

            <button
              type="submit"
              disabled={savingProfile}
              className="px-4 py-2.5 rounded-xl bg-[#162036] hover:bg-[#1E2B48] border border-white/10 text-sm font-medium text-white flex items-center gap-2 transition-colors cursor-pointer"
            >
              <UserCheck className="h-4 w-4 text-blue-400" />
              <span>{savingProfile ? 'Saving...' : 'Save Username'}</span>
            </button>
          </form>
        </section>

        {/* Change Password */}
        <section className="rounded-2xl bg-[#0E1525] border border-white/10 p-6 space-y-5">
          <div className="flex items-center gap-2.5">
            <KeyRound className="h-4 w-4 text-blue-400" />
            <h2 className="text-base font-semibold text-white">Change Password</h2>
          </div>

          <form onSubmit={handleChangePassword} className="space-y-4">
            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1.5">
                Current Password
              </label>
              <input
                type="password"
                required
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
                className="w-full rounded-xl bg-[#070B14] border border-white/10 px-4 py-2.5 text-sm text-white focus:outline-none focus:border-blue-500"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1.5">
                New Password
              </label>
              <input
                type="password"
                required
                minLength={8}
                maxLength={128}
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                className="w-full rounded-xl bg-[#070B14] border border-white/10 px-4 py-2.5 text-sm text-white focus:outline-none focus:border-blue-500"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1.5">
                Confirm New Password
              </label>
              <input
                type="password"
                required
                minLength={8}
                maxLength={128}
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                className="w-full rounded-xl bg-[#070B14] border border-white/10 px-4 py-2.5 text-sm text-white focus:outline-none focus:border-blue-500"
              />
            </div>

            {passwordStatus && (
              <div
                className={`rounded-xl px-4 py-2.5 text-xs border ${
                  passwordStatus.type === 'ok'
                    ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-200'
                    : 'bg-red-500/10 border-red-500/30 text-red-200'
                }`}
              >
                {passwordStatus.text}
              </div>
            )}

            <button
              type="submit"
              disabled={savingPassword}
              className="px-4 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 disabled:opacity-60 text-sm font-medium text-white flex items-center gap-2 transition-colors cursor-pointer"
            >
              <Check className="h-4 w-4" />
              <span>{savingPassword ? 'Updating...' : 'Update Password'}</span>
            </button>
          </form>
        </section>
      </div>
    </div>
  );
}
