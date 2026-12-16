import { useState } from 'react';
import { Globe, Lock } from 'lucide-react';
import {
  AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Choice } from '@/components/play/OpenGameChoice';
import { PublicNameForm } from '@/components/play/PublicNameForm';
import { useToast } from '@/hooks/use-toast';
import { useLeagueActions, type League, type LeagueVisibility } from '@/hooks/useLeagues';
import { refreshPublicPlayAccess, usePublicPlayAccess } from '@/hooks/usePublicPlayAvailable';

interface LeagueVisibilityCardProps {
  league: League;
  memberCount: number;
  /** Called after the league changed, so the page can reload it. */
  onChanged: () => void;
}

/**
 * "Who can join?" in the league settings: Private (invite only) or Public (anyone signed in can find it and ask to join; you approve each request).
 * Either change asks for a confirmation first. Going public also needs the admin's own public name and a league
 * name that passes the word filter; the database checks both and its reason is shown here.
 */
export function LeagueVisibilityCard({ league, memberCount, onChanged }: LeagueVisibilityCardProps) {
  const { toast } = useToast();
  const access = usePublicPlayAccess();
  const { setLeagueVisibility } = useLeagueActions();
  const [target, setTarget] = useState<LeagueVisibility | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const current: LeagueVisibility = league.visibility === 'public' ? 'public' : 'private';
  const cap = league.member_cap ?? 50;
  const needsName = target === 'public' && access.ready && !access.hasName;

  const choose = (next: LeagueVisibility) => {
    if (next === current) return;
    setError(null);
    setTarget(next);
  };

  const confirm = async () => {
    if (!target) return;
    setSaving(true);
    setError(null);
    const result = await setLeagueVisibility(league.id, target);
    setSaving(false);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    toast({ title: target === 'public' ? 'This league is now public.' : 'This league is now private.' });
    setTarget(null);
    onChanged();
  };

  return (
    <div className="flex flex-col gap-4">
      <p id="league-visibility-label" className="m-0 text-sm font-semibold uppercase tracking-wide text-purple-300">
        Who can join
      </p>
      <div role="radiogroup" aria-labelledby="league-visibility-label" className="flex flex-col gap-3 sm:flex-row">
        <Choice
          active={current === 'private'}
          onClick={() => choose('private')}
          icon={<Lock className="h-5 w-5" aria-hidden />}
          title="Private"
          hint="Only people you invite can see or join this league."
        />
        <Choice
          active={current === 'public'}
          onClick={() => choose('public')}
          icon={<Globe className="h-5 w-5" aria-hidden />}
          title="Public"
          hint="Anyone signed in can find it and ask to join. You approve each request. Names and photos show, emails never do."
        />
      </div>
      {current === 'public' && (
        <p className="m-0 font-brockmann text-sm text-greyscale-blue-300">
          {memberCount} of {cap} members. Messages are off in public leagues, and only you can add drafts.
        </p>
      )}

      <AlertDialog open={target !== null} onOpenChange={(open) => { if (!open && !saving) setTarget(null); }}>
        <AlertDialogContent className="border-[#49474B] bg-[#0E0E0F] font-brockmann text-greyscale-blue-50 sm:max-w-[520px]">
          {needsName ? (
            <>
              <AlertDialogHeader>
                <AlertDialogTitle className="font-brockmann">Choose your public name first</AlertDialogTitle>
                <AlertDialogDescription className="font-brockmann text-sm text-[#BDC3C2]">
                  Strangers will see you as this league&apos;s admin by your public name.
                </AlertDialogDescription>
              </AlertDialogHeader>
              <PublicNameForm
                reason={access.nameReason}
                onSaved={refreshPublicPlayAccess}
                onCancel={() => setTarget(null)}
              />
            </>
          ) : (
            <>
              <AlertDialogHeader>
                <AlertDialogTitle className="font-brockmann">
                  {target === 'public' ? 'Make this league public?' : 'Make this league private?'}
                </AlertDialogTitle>
                <AlertDialogDescription className="font-brockmann text-sm leading-6 text-[#BDC3C2]">
                  {target === 'public'
                    ? 'Anyone signed in will be able to find this league, read its standings and drafts, and ask to join. Nobody gets in until you approve their request. Members show by their public name and photo (someone without a public name shows as "Member"). Emails never show. Messages are turned off and only you can add drafts. Members who are already here will see a notice and can leave.'
                    : 'The league disappears from the Public leagues list and strangers can no longer open it. Nobody is removed, and messages come back.'}
                </AlertDialogDescription>
              </AlertDialogHeader>
              {error && (
                <p role="alert" className="m-0 font-brockmann text-sm text-[#FF8A8A]">{error}</p>
              )}
              <AlertDialogFooter>
                <AlertDialogCancel
                  disabled={saving}
                  className="border-[#49474B] bg-transparent font-brockmann text-greyscale-blue-100 hover:bg-white/10 hover:text-white"
                >
                  Cancel
                </AlertDialogCancel>
                <Button
                  type="button"
                  onClick={() => void confirm()}
                  disabled={saving}
                  className="bg-[#7142FF] font-brockmann text-greyscale-blue-100 hover:bg-[#6338e0]"
                >
                  {saving ? 'Saving…' : target === 'public' ? 'Make public' : 'Make private'}
                </Button>
              </AlertDialogFooter>
            </>
          )}
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
