import React, { useState, useEffect, useMemo, useRef } from 'react';
import { Helmet } from 'react-helmet-async';
import { socialShareImageMetaNodes } from '@/components/seo/SocialShareImageMeta';
import { useParams, useNavigate, Link } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Users, User, Bot } from 'lucide-react';
import { MultiPersonIcon, TrashIcon } from '@/components/icons';
import { useToast } from '@/hooks/use-toast';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { useMultiplayerDraft } from '@/hooks/useMultiplayerDraft';
import { useProfile } from '@/hooks/useProfile';
import { useDraftCategories } from '@/hooks/useDraftCategories';
import EnhancedCategoriesForm from '@/components/EnhancedCategoriesForm';
import { DraftPageHeader } from '@/components/DraftPageHeader';
import { Form } from '@/components/ui/form';
import { useForm } from 'react-hook-form';
import { DraftSetupForm } from '@/hooks/useDraftForm';
import { Participant } from '@/types/participant';
import { getRandomAIName } from '@/data/aiNames';
import { useLeagueActions } from '@/hooks/useLeagues';
import { useLeagueSetup } from '@/hooks/useLeagueSetup';
import { useOpenGameSetup, createOpenGame } from '@/hooks/useOpenGameSetup';
import { OpenGameChoice } from '@/components/play/OpenGameChoice';
import {
  LeagueToggleCard,
  LeagueMemberPicker,
  ParticipantIdentity,
  HostIdentity,
  findLeagueMember,
  useResetParticipantsOnLeagueSwitch,
} from '@/components/league/LeagueSetupSection';

const isEmailValid = (email: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);

interface ThemeDraftSetupProps {
  theme: 'people' | 'year';
}

const ThemeDraftSetup = ({ theme }: ThemeDraftSetupProps) => {
  const params = useParams<{ name?: string; year?: string }>();
  const navigate = useNavigate();
  const { toast } = useToast();
  const { participantId, loading: sessionLoading } = useCurrentUser();
  const { createMultiplayerDraft, loading: creatingDraft } = useMultiplayerDraft();
  const { profile, getDisplayName, loading: profileLoading } = useProfile();
  const { addDraftToLeague } = useLeagueActions();
  const leagueSetup = useLeagueSetup();
  // "Who can join?": friends I invite (default) or open to the public. Only offered while public play is open.
  const openSetup = useOpenGameSetup(leagueSetup.enabled);

  const option = useMemo(() => {
    if (theme === 'people' && params.name) {
      try {
        return decodeURIComponent(params.name);
      } catch {
        return params.name;
      }
    }
    if (theme === 'year' && params.year) return params.year;
    return '';
  }, [theme, params.name, params.year]);

  const [draftMode, setDraftMode] = useState<'local' | 'multiplayer'>('local');
  const [participants, setParticipants] = useState<Participant[]>([]);
  const [newParticipant, setNewParticipant] = useState('');
  const [isAddButtonHovered, setIsAddButtonHovered] = useState(false);
  const [hoveredRemoveButton, setHoveredRemoveButton] = useState<string | null>(null);

  const canCreateMultiplayer = !!participantId;
  const isPreparingSession = draftMode === 'multiplayer' && (sessionLoading || !canCreateMultiplayer);

  const hostName = useMemo(() => {
    if (profileLoading) return '';
    return getDisplayName();
  }, [getDisplayName, profileLoading]);

  useResetParticipantsOnLeagueSwitch(leagueSetup, setParticipants, hostName);

  const categories = useDraftCategories(theme);

  const form = useForm<DraftSetupForm>({
    defaultValues: { participants: [], categories: [] },
  });

  useEffect(() => {
    if (!option) {
      navigate('/', { replace: true });
    }
  }, [option, navigate]);

  // League drafts are multiplayer-only: the standings need a signed-in account per player.
  useEffect(() => {
    if (leagueSetup.enabled) setDraftMode('multiplayer');
  }, [leagueSetup.enabled]);

  // The host's name can change while setting up: right after sign-in it is the
  // account email, then becomes the profile name once the profile loads. Swap the
  // old host row out so the email isn't left behind as a second "participant".
  const lastHostName = useRef('');
  useEffect(() => {
    const previousHost = lastHostName.current;
    lastHostName.current = hostName;
    if (draftMode === 'multiplayer' && hostName) {
      setParticipants((prev) => {
        const others = prev.filter((p) => p.isAI || (p.name !== hostName && p.name !== previousHost));
        return [{ name: hostName, isAI: false }, ...others];
      });
    } else if (draftMode === 'local' && hostName) {
      setParticipants((prev) => prev.filter((p) => p.name !== hostName && p.name !== previousHost));
    }
  }, [draftMode, hostName]);

  const handleAddParticipant = () => {
    const trimmed = newParticipant.trim();
    if (trimmed && !participants.some(p => p.name === trimmed)) {
      setParticipants((prev) => [...prev, { name: trimmed, isAI: false }]);
      setNewParticipant('');
    }
  };

  const handleAddAIParticipant = () => {
    const aiName = getRandomAIName();
    if (!participants.some(p => p.name === aiName)) {
      setParticipants((prev) => [...prev, { name: aiName, isAI: true }]);
    }
  };

  const handleAddEmails = (emails: string[]) => {
    setParticipants((prev) => {
      const existing = new Set(prev.map((p) => p.name.toLowerCase()));
      const fresh = emails
        .map((e) => e.trim())
        .filter((e) => e && !existing.has(e.toLowerCase()))
        .map((e) => ({ name: e, isAI: false }));
      return fresh.length ? [...prev, ...fresh] : prev;
    });
  };

  const handleRemoveEmails = (emails: string[]) => {
    const remove = new Set(emails.map((e) => e.trim().toLowerCase()));
    setParticipants((prev) => prev.filter((p) => p.name === hostName || p.isAI || !remove.has(p.name.trim().toLowerCase())));
  };

  const handleRemoveParticipant = (participant: Participant) => {
    if (draftMode === 'multiplayer' && participant.name === hostName) {
      toast({
        title: 'Cannot remove host',
        description: 'The host must remain as a participant in multiplayer drafts.',
        variant: 'default',
      });
      return;
    }
    setParticipants((prev) => prev.filter((p) => p.name !== participant.name));
  };

  // The Participants list shows the host, typed-in emails and AI players. League
  // members are chosen in the league members section instead.
  const listedParticipants = participants.filter(
    (p) =>
      (draftMode !== 'multiplayer' || p.name !== hostName) &&
      !(draftMode === 'multiplayer' && !p.isAI && findLeagueMember(leagueSetup.members, p.name)),
  );

  const handleSubmit = form.handleSubmit(async (data) => {
    if (!option || !data.categories.length) {
      toast({
        title: 'Error',
        description: 'Please select at least one category',
        variant: 'destructive',
      });
      return;
    }

    if (draftMode === 'local') {
      if (participants.length < 2) {
        toast({
          title: 'Not Enough Participants',
          description: 'Please add at least 2 participants to create a local draft.',
          variant: 'destructive',
        });
        return;
      }
    }

    // Open to the public: no email list. The game is opened on the server and listed for anyone to join.
    if (draftMode === 'multiplayer' && openSetup.isOpen) {
      if (openSetup.problem) {
        toast({ title: 'Almost there', description: openSetup.problem, variant: 'destructive' });
        return;
      }
      openSetup.setSubmitting(true);
      try {
        const id = await createOpenGame(openSetup.settings, {
          title: theme === 'year' ? option : `${option} filmography`,
          theme,
          option,
          categories: data.categories,
        });
        navigate(`/draft/${id}`);
      } catch (err) {
        toast({
          title: "Couldn't open the game",
          description: err instanceof Error ? err.message : 'Please try again.',
          variant: 'destructive',
        });
      } finally {
        openSetup.setSubmitting(false);
      }
      return;
    }

    if (draftMode === 'multiplayer') {
      // Separate human participants (emails) from AI participants
      const humanParticipants = participants
        .filter(p => p.name !== hostName && !p.isAI)
        .map(p => p.name);
      const aiParticipants = participants
        .filter(p => p.name !== hostName && p.isAI)
        .map(p => p.name);

      const invalidEmails = humanParticipants.filter((email) => !isEmailValid(email));
      if (invalidEmails.length > 0) {
        toast({
          title: 'Invalid Email Addresses',
          description: `Please enter valid email addresses for: ${invalidEmails.join(', ')}`,
          variant: 'destructive',
        });
        return;
      }
      if (!participantId) {
        toast({
          title: 'Session not ready',
          description: 'Please wait a moment for your session to load, then try again.',
          variant: 'destructive',
        });
        return;
      }
      if (leagueSetup.enabled && !leagueSetup.league) {
        toast({
          title: 'Choose a league',
          description: 'Pick which league this draft belongs to, or turn off "Part of a league".',
          variant: 'destructive',
        });
        return;
      }

      const draftId = await createMultiplayerDraft({
        title: option,
        theme,
        option,
        hostDisplayName: hostName || 'Host',
        categories: data.categories,
        participantEmails: humanParticipants,
        aiParticipantNames: aiParticipants,
      });
      if (leagueSetup.league && draftId) {
        const added = await addDraftToLeague(leagueSetup.league.id, draftId);
        if (!added) {
          toast({
            title: 'Draft created, but not added to the league',
            description: 'You can add it from your profile once the draft is finished.',
            variant: 'destructive',
          });
        }
      }
      navigate(`/draft/${draftId}`);
      return;
    }

    navigate('/draft', {
      state: {
        theme,
        option,
        participants,
        categories: data.categories,
        isMultiplayer: false,
        forceNewDraft: true,
      },
    });
  });

  if (!option) {
    return null;
  }

  const setupUrl =
    theme === 'people'
      ? `/draft/people/${encodeURIComponent(option)}/setup`
      : `/draft/year/${option}/setup`;

  const pageTitle = `Setup draft – ${option}`;

  return (
    <>
      <Helmet>
        <title>Movie Drafter - {pageTitle}</title>
        <meta name="description" content={`Set up your ${theme === 'people' ? 'person' : 'year'} movie draft: ${option}. Choose participants and categories.`} />
        <link rel="canonical" href={`https://moviedrafter.com${setupUrl}`} />
        <meta property="og:title" content={`Movie Drafter - ${pageTitle}`} />
        <meta property="og:description" content={`Set up your ${theme === 'people' ? 'person' : 'year'} movie draft: ${option}. Choose participants and categories.`} />
        <meta property="og:url" content={`https://moviedrafter.com${setupUrl}`} />
        {socialShareImageMetaNodes()}
        <meta name="twitter:title" content={`Movie Drafter - ${pageTitle}`} />
        <meta name="twitter:description" content={`Set up your ${theme === 'people' ? 'person' : 'year'} movie draft: ${option}. Choose participants and categories.`} />
      </Helmet>
      <div className="min-h-screen" style={{ background: 'linear-gradient(140deg, #100029 16%, #160038 50%, #100029 83%)' }}>
        <style>{`
          input::placeholder {
            color: var(--Text-Light-grey, #BDC3C2) !important;
          }
        `}</style>
        <div className="container mx-auto px-4 py-8">
          <div className="max-w-4xl mx-auto space-y-6">
            <div className="w-full flex flex-col gap-2">
              <Link
                to="/"
                className="text-greyscale-blue-300 hover:text-greyscale-blue-100 text-sm font-brockmann self-start"
              >
                ← Change {theme === 'people' ? 'person' : 'year'}
              </Link>
            </div>

            <DraftPageHeader label="SETTING UP" option={option} theme={theme} className="mb-0" />

            <LeagueToggleCard setup={leagueSetup} />

            {/* Select Draft Mode */}
            <div className="w-full p-6 bg-greyscale-purp-900 rounded-card flex flex-col gap-6" style={{ boxShadow: 'var(--shadow-card-glow)' }}>
              <div className="self-stretch flex flex-col justify-center items-center gap-2">
                <h2 className="text-greyscale-blue-100 text-2xl font-bold leading-8 tracking-wide font-brockmann m-0">
                  Select A Mode
                </h2>
              </div>
              <div className="self-stretch flex flex-col sm:flex-row items-stretch sm:items-start gap-4">
                <button
                  type="button"
                  onClick={() => setDraftMode('local')}
                  disabled={leagueSetup.enabled}
                  title={leagueSetup.enabled ? 'League drafts are online multiplayer' : undefined}
                  className={`flex-1 h-20 min-h-[80px] w-full sm:min-w-[294px] px-4 sm:px-9 py-2 rounded-[6px] flex justify-center items-center gap-4 text-lg font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
                    draftMode === 'local' ? 'bg-brand-primary text-greyscale-blue-100' : 'bg-greyscale-purp-850 text-greyscale-blue-100 hover:bg-greyscale-purp-800 active:bg-purple-800'
                  }`}
                  style={{
                    height: '80px',
                    ...(draftMode !== 'local' ? { outline: '1px solid #49474B', outlineOffset: '-1px' } : {}),
                  }}
                >
                  <User className="w-6 h-6" />
                  <span className="font-brockmann">Local Draft</span>
                </button>
                <button
                  type="button"
                  onClick={() => setDraftMode('multiplayer')}
                  className={`flex-1 h-20 min-h-[80px] w-full sm:min-w-[294px] px-4 sm:px-9 py-2 rounded-[6px] flex justify-center items-center gap-4 text-lg font-medium transition-colors ${
                    draftMode === 'multiplayer' ? 'bg-brand-primary text-greyscale-blue-100' : 'bg-greyscale-purp-850 text-greyscale-blue-100 hover:bg-greyscale-purp-800 active:bg-purple-800'
                  }`}
                  style={{
                    height: '80px',
                    ...(draftMode !== 'multiplayer' ? { outline: '1px solid #49474B', outlineOffset: '-1px' } : {}),
                  }}
                >
                  <Users className="w-6 h-6" />
                  <span className="font-brockmann">Online Multiplayer</span>
                </button>
              </div>
              {draftMode === 'multiplayer' && <OpenGameChoice setup={openSetup} leagueEnabled={leagueSetup.enabled} />}
              {draftMode === 'multiplayer' && !openSetup.isOpen && (
                <div className="self-stretch p-4 bg-teal-900 rounded flex flex-col" style={{ outline: '1px solid #B2FFEA', outlineOffset: '-1px' }}>
                  <p className="text-teal-200 text-sm font-medium leading-5 font-brockmann m-0">
                    <span className="font-bold">Multiplayer Mode:</span>{' '}
                    Enter email addresses of friends you want to invite. They&apos;ll receive an email invitation to join your draft.
                  </p>
                </div>
              )}
            </div>

            {/* Add Participants (not needed for an open game: the public joins instead) */}
            {!openSetup.isOpen && (
            <div className="p-6 bg-greyscale-purp-900 rounded-card flex flex-col gap-6" style={{ boxShadow: 'var(--shadow-card-glow)' }}>
              <div className="flex items-center gap-2">
                <MultiPersonIcon className="w-6 h-6 text-purple-300" />
                <h2 className="text-greyscale-blue-100 text-xl font-brockmann font-medium leading-7 m-0">
                  Add Participants
                </h2>
              </div>
              <div className="flex gap-2">
                <Input
                  placeholder={draftMode === 'multiplayer' ? 'Enter participant email...' : 'Enter participant name...'}
                  value={newParticipant}
                  onChange={(e) => setNewParticipant(e.target.value)}
                  onKeyPress={(e) => e.key === 'Enter' && (e.preventDefault(), handleAddParticipant())}
                  className="flex-1 rounded-[2px] bg-greyscale-purp-850 text-greyscale-blue-100 placeholder:text-greyscale-blue-500 border-0 focus:border-0"
                  style={{ outline: '1px solid #666469', outlineOffset: '-1px' }}
                />
                <button
                  type="button"
                  onClick={handleAddParticipant}
                  onMouseEnter={() => setIsAddButtonHovered(true)}
                  onMouseLeave={() => setIsAddButtonHovered(false)}
                  className="px-4 py-2 bg-brand-primary text-greyscale-blue-100 text-sm font-brockmann font-medium leading-5 rounded-[2px] flex justify-center items-center transition-colors"
                  style={{
                    background: isAddButtonHovered ? 'var(--Purple-300, #907AFF)' : 'var(--Brand-Primary, #7142FF)',
                  }}
                >
                  Add
                </button>
                <button
                  type="button"
                  onClick={handleAddAIParticipant}
                  className="px-4 py-2 bg-purple-600 hover:bg-purple-500 text-white text-sm font-brockmann font-medium leading-5 rounded-[2px] flex justify-center items-center gap-2 transition-colors"
                  title="Add AI Player"
                >
                  <Bot size={16} />
                  Add AI
                </button>
              </div>
              {(listedParticipants.length > 0 || (draftMode === 'multiplayer' && hostName)) && (
                <div className="flex flex-col gap-3">
                  <p className="text-greyscale-blue-300 text-base font-normal leading-6 font-brockmann m-0">
                    Participants (
                    {draftMode === 'multiplayer' && hostName
                      ? listedParticipants.length + 1
                      : listedParticipants.length}
                    ):
                  </p>
                  <div className="flex flex-wrap gap-2">
                    {draftMode === 'multiplayer' && hostName && (
                      <div className="py-1.5 pl-2 pr-4 bg-brand-primary rounded-full flex items-center gap-2" title="Host (cannot be removed)">
                        <HostIdentity name={hostName} email={profile?.email} avatarUrl={profile?.avatar_url} />
                      </div>
                    )}
                    {listedParticipants.map((participant) => {
                      return (
                      <div
                        key={participant.name}
                        className={`py-2 pl-4 pr-[10px] bg-brand-primary rounded-full flex items-center gap-2 ${
                          draftMode === 'multiplayer' && !participant.isAI && !isEmailValid(participant.name) && participant.name !== hostName ? 'bg-red-900 border border-red-500' : ''
                        }`}
                      >
                        <ParticipantIdentity participant={participant} multiplayer={draftMode === 'multiplayer'} />
                        {participant.isAI && <span className="text-xs text-greyscale-blue-100 opacity-75">(AI)</span>}
                        {draftMode === 'multiplayer' && !participant.isAI && participant.name !== hostName && !isEmailValid(participant.name) && (
                          <span className="text-xs text-red-400 ml-1">Invalid</span>
                        )}
                        <button
                          type="button"
                          onClick={() => handleRemoveParticipant(participant)}
                          onMouseEnter={() => setHoveredRemoveButton(participant.name)}
                          onMouseLeave={() => setHoveredRemoveButton(null)}
                          className="p-1 rounded-xl flex justify-center items-center hover:bg-purple-300 transition-colors"
                          style={{ background: hoveredRemoveButton === participant.name ? 'var(--Purple-300, #907AFF)' : 'transparent' }}
                        >
                          <TrashIcon className="w-4 h-4 text-greyscale-blue-100" />
                        </button>
                      </div>
                      );
                    })}
                  </div>
                </div>
              )}
              <LeagueMemberPicker
                setup={leagueSetup}
                participants={participants}
                hostName={hostName}
                selfId={participantId}
                onAddEmails={handleAddEmails}
                onRemoveEmails={handleRemoveEmails}
              />
            </div>
            )}

            {/* Categories */}
            <Form {...form}>
              <form onSubmit={handleSubmit} className="space-y-8">
                <EnhancedCategoriesForm
                  form={form}
                  categories={categories}
                  theme={theme}
                  playerCount={openSetup.isOpen ? openSetup.settings.seats : Math.max(participants.length, draftMode === 'multiplayer' ? 2 : 1)}
                  selectedOption={option}
                  draftMode={draftMode === 'local' ? 'single' : 'multiplayer'}
                  participants={participants}
                />
                <div className="text-center">
                  <Button
                    type="submit"
                    disabled={creatingDraft || isPreparingSession || openSetup.submitting}
                    className="bg-yellow-500 hover:bg-yellow-300 text-greyscale-blue-800 font-brockmann font-semibold px-6 py-3 text-base rounded-[2px] tracking-wide"
                    size="lg"
                  >
                    {isPreparingSession ? 'Preparing session...' : openSetup.submitting ? 'Opening the game...' : creatingDraft ? 'Creating...' : openSetup.isOpen ? 'Open the game' : draftMode === 'multiplayer' ? 'Create Multiplayer Draft' : 'Start Draft'}
                  </Button>
                </div>
              </form>
            </Form>
          </div>
        </div>
      </div>
    </>
  );
};

export default ThemeDraftSetup;
