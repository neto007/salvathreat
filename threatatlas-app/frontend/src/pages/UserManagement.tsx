import { useState, useEffect } from 'react';
import { useAuth } from '@/contexts/AuthContext';
import { useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import { Trans, useTranslation } from 'react-i18next';
import { api } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
  DialogFooter,
} from '@/components/ui/dialog';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { Badge } from '@/components/ui/badge';
import { UserPlus, Mail, Trash2, RefreshCw, Loader2, Pencil, CheckCircle2, XCircle, AlertTriangle } from 'lucide-react';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import SsoProvidersSection from '@/components/SsoProvidersSection';
import GroupsSection from '@/components/GroupsSection';
import ScimTokensSection from '@/components/ScimTokensSection';

interface User {
  id: number;
  email: string;
  username: string;
  full_name: string | null;
  role: 'admin' | 'standard' | 'read_only';
  is_active: boolean;
  created_at: string;
}

interface Invitation {
  id: number;
  email: string;
  role: 'admin' | 'standard' | 'read_only';
  invited_by: number;
  is_accepted: boolean;
  expires_at: string;
  created_at: string;
}

export default function UserManagement() {
  const { t, i18n } = useTranslation(['userManagement', 'common']);
  const { isAdmin, user: currentUser } = useAuth();
  const navigate = useNavigate();
  const [users, setUsers] = useState<User[]>([]);
  const [invitations, setInvitations] = useState<Invitation[]>([]);
  const [loading, setLoading] = useState(true);
  const [inviteDialogOpen, setInviteDialogOpen] = useState(false);
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteRole, setInviteRole] = useState<'admin' | 'standard' | 'read_only'>('standard');
  const [inviteError, setInviteError] = useState<React.ReactNode>(null);
  const [inviteLoading, setInviteLoading] = useState(false);

  const [createDialogOpen, setCreateDialogOpen] = useState(false);
  const [createUsername, setCreateUsername] = useState('');
  const [createEmail, setCreateEmail] = useState('');
  const [createFullName, setCreateFullName] = useState('');
  const [createPassword, setCreatePassword] = useState('');
  const [createRole, setCreateRole] = useState<'admin' | 'standard' | 'read_only'>('standard');
  const [createError, setCreateError] = useState<React.ReactNode>(null);
  const [createLoading, setCreateLoading] = useState(false);

  // Edit User State
  const [editDialogOpen, setEditDialogOpen] = useState(false);
  const [editingUser, setEditingUser] = useState<User | null>(null);
  const [editUsername, setEditUsername] = useState('');
  const [editEmail, setEditEmail] = useState('');
  const [editFullName, setEditFullName] = useState('');
  const [editPassword, setEditPassword] = useState('');
  const [editRole, setEditRole] = useState<'admin' | 'standard' | 'read_only'>('standard');
  const [editIsActive, setEditIsActive] = useState(true);
  const [editError, setEditError] = useState<React.ReactNode>(null);
  const [editLoading, setEditLoading] = useState(false);

  // Delete User State
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [userToDelete, setUserToDelete] = useState<User | null>(null);

  useEffect(() => {
    if (!isAdmin) {
      navigate('/');
      return;
    }
    loadData();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isAdmin]); // navigate is stable and doesn't need to be in deps

  const loadData = async () => {
    setLoading(true);
    try {
      const [usersRes, invitationsRes] = await Promise.all([
        api.get('/users'),
        api.get('/invitations?include_expired=false&include_accepted=false'),
      ]);
      setUsers(usersRes.data);
      setInvitations(invitationsRes.data);
    } catch (err) {
      console.error('Failed to load data:', err);
      toast.error(t('userManagement.toasts.loadDataFailed'));
    } finally {
      setLoading(false);
    }
  };

  const formatError = (err: any): React.ReactNode => {
    const detail = err.response?.data?.detail;
    if (!detail) return t('userManagement.errors.unexpected');

    if (typeof detail === 'string') return detail;

    if (Array.isArray(detail)) {
      return (
        <div className="space-y-1">
          <p className="font-semibold text-xs mb-1 opacity-80 flex items-center">
            <AlertTriangle className="h-3 w-3 mr-1" />
            {t('userManagement.errors.fixFollowing')}
          </p>
          <ul className="list-disc list-inside space-y-0.5 text-xs">
            {detail.map((d: any, i: number) => (
              <li key={i} className="leading-relaxed">
                <span className="font-bold uppercase tracking-tight text-[10px] bg-destructive/10 px-1 rounded mr-1">
                  {d.loc[d.loc.length - 1]}
                </span>
                {d.msg}
              </li>
            ))}
          </ul>
        </div>
      );
    }
    
    return JSON.stringify(detail);
  };

  const handleInviteUser = async () => {
    setInviteError('');
    setInviteLoading(true);

    try {
      await api.post('/invitations', {
        email: inviteEmail,
        role: inviteRole,
      });

      // Reset form and close dialog
      setInviteEmail('');
      setInviteRole('standard');
      setInviteDialogOpen(false);
      toast.success(t('userManagement.toasts.invitationSent'));

      // Reload data
      await loadData();
    } catch (err: any) {
      setInviteError(formatError(err));
      toast.error(t('userManagement.toasts.invitationSendFailed'));
    } finally {
      setInviteLoading(false);
    }
  };

  const handleResendInvitation = async (id: number) => {
    try {
      await api.post(`/invitations/${id}/resend`);
      toast.success(t('userManagement.toasts.invitationResent'));
    } catch (err: any) {
      toast.error(t('userManagement.toasts.invitationResendFailed'));
    }
  };

  const handleCreateUser = async () => {
    setCreateError('');
    setCreateLoading(true);

    try {
      await api.post('/users', {
        username: createUsername,
        email: createEmail,
        full_name: createFullName || null,
        password: createPassword,
        role: createRole,
      });

      // Reset form and close dialog
      setCreateUsername('');
      setCreateEmail('');
      setCreateFullName('');
      setCreatePassword('');
      setCreateRole('standard');
      setCreateDialogOpen(false);
      toast.success(t('userManagement.toasts.userCreated'));

      // Reload data
      await loadData();
    } catch (err: any) {
      setCreateError(formatError(err));
      toast.error(t('userManagement.toasts.userCreateFailed'));
    } finally {
      setCreateLoading(false);
    }
  };

  const openEditDialog = (user: User) => {
    setEditingUser(user);
    setEditUsername(user.username || '');
    setEditEmail(user.email || '');
    setEditFullName(user.full_name || '');
    setEditPassword('');
    setEditRole(user.role);
    setEditIsActive(user.is_active);
    setEditError('');
    setEditDialogOpen(true);
  };

  const handleEditUser = async () => {
    if (!editingUser) return;
    
    setEditError('');
    setEditLoading(true);

    try {
      const updateData: any = {
        username: editUsername,
        email: editEmail,
        full_name: editFullName || null,
        role: editRole,
        is_active: editIsActive,
      };

      if (editPassword) {
        updateData.password = editPassword;
      }

      await api.put(`/users/${editingUser.id}`, updateData);

      setEditDialogOpen(false);
      setEditingUser(null);
      toast.success(t('userManagement.toasts.userUpdated'));
      await loadData();
    } catch (err: any) {
      setEditError(formatError(err));
      toast.error(t('userManagement.toasts.userUpdateFailed'));
    } finally {
      setEditLoading(false);
    }
  };

  const handleDeleteUser = async () => {
    if (!userToDelete) return;

    try {
      await api.delete(`/users/${userToDelete.id}`);
      setDeleteDialogOpen(false);
      setUserToDelete(null);
      toast.success(t('userManagement.toasts.userDeleted'));
      await loadData();
    } catch (err: any) {
      toast.error(t('userManagement.toasts.userDeleteFailed'));
    }
  };

  const handleRevokeInvitation = async (id: number) => {
    if (!confirm(t('userManagement.confirm.revokeInvitation'))) {
      return;
    }

    try {
      await api.delete(`/invitations/${id}`);
      toast.success(t('userManagement.toasts.invitationRevoked'));
      await loadData();
    } catch (err: any) {
      toast.error(t('userManagement.toasts.invitationRevokeFailed'));
    }
  };

  const getRoleBadgeVariant = (role: string) => {
    switch (role) {
      case 'admin':
        return 'destructive';
      case 'standard':
        return 'default';
      case 'read_only':
        return 'secondary';
      default:
        return 'outline';
    }
  };

  const getRoleLabel = (role: string) => {
    switch (role) {
      case 'admin':
        return t('common:roles.admin');
      case 'standard':
        return t('common:roles.standard');
      case 'read_only':
        return t('common:roles.read_only');
      default:
        return role;
    }
  };

  const formatDate = (dateString: string) => {
    const dateLocale = i18n.language.startsWith('pt') ? 'pt-BR' : 'en-US';
    return new Date(dateString).toLocaleDateString(dateLocale, {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
    });
  };

  if (!isAdmin) {
    return null;
  }

  if (loading) {
    return (
      <div className="flex items-center justify-center h-screen">
        <Loader2 className="h-8 w-8 animate-spin text-primary" />
      </div>
    );
  }

  return (
    <div className="flex-1 space-y-6 mx-auto p-4 animate-fadeIn">
      <div className="flex items-center justify-end">
        <div className="flex gap-3">
          <Dialog open={createDialogOpen} onOpenChange={setCreateDialogOpen}>
            <DialogTrigger asChild>
              <Button size="lg" variant="outline" className="shadow-md">
                <UserPlus className="h-4 w-4 mr-2" />
                {t('userManagement.buttons.createUser')}
              </Button>
            </DialogTrigger>
            <DialogContent className="!max-w-xl max-h-[90vh] overflow-y-auto">
              <DialogHeader>
                <DialogTitle>{t('userManagement.createDialog.title')}</DialogTitle>
                <DialogDescription>
                  {t('userManagement.createDialog.description')}
                </DialogDescription>
              </DialogHeader>
              <div className="space-y-4 py-4">
                <div className="space-y-2">
                  <Label htmlFor="create-username">{t('userManagement.createDialog.usernameLabel')}</Label>
                  <Input
                    id="create-username"
                    value={createUsername}
                    onChange={(e) => setCreateUsername(e.target.value)}
                    placeholder={t('userManagement.createDialog.usernamePlaceholder')}
                    required
                    disabled={createLoading}
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="create-email">{t('userManagement.createDialog.emailLabel')}</Label>
                  <Input
                    id="create-email"
                    type="email"
                    value={createEmail}
                    onChange={(e) => setCreateEmail(e.target.value)}
                    placeholder={t('userManagement.createDialog.emailPlaceholder')}
                    required
                    disabled={createLoading}
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="create-fullname">{t('userManagement.createDialog.fullNameLabel')}</Label>
                  <Input
                    id="create-fullname"
                    value={createFullName}
                    onChange={(e) => setCreateFullName(e.target.value)}
                    placeholder={t('userManagement.createDialog.fullNamePlaceholder')}
                    disabled={createLoading}
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="create-password">{t('userManagement.createDialog.passwordLabel')}</Label>
                  <Input
                    id="create-password"
                    type="password"
                    value={createPassword}
                    onChange={(e) => setCreatePassword(e.target.value)}
                    placeholder={t('userManagement.createDialog.passwordPlaceholder')}
                    required
                    disabled={createLoading}
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="create-role">{t('userManagement.createDialog.roleLabel')}</Label>
                  <Select
                    value={createRole}
                    onValueChange={(value: any) => setCreateRole(value)}
                    disabled={createLoading}
                  >
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="admin">{t('userManagement.createDialog.roleOptions.admin', { role: t('common:roles.admin') })}</SelectItem>
                      <SelectItem value="standard">{t('userManagement.createDialog.roleOptions.standard', { role: t('common:roles.standard') })}</SelectItem>
                      <SelectItem value="read_only">{t('userManagement.createDialog.roleOptions.readOnly', { role: t('common:roles.read_only') })}</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                {createError && (
                  <div className="text-sm text-destructive bg-destructive/10 p-3 rounded-lg border border-destructive/20">
                    {createError}
                  </div>
                )}
              </div>
              <DialogFooter>
                <Button
                  variant="outline"
                  onClick={() => setCreateDialogOpen(false)}
                  disabled={createLoading}
                >
                  {t('userManagement.createDialog.cancel')}
                </Button>
                <Button onClick={handleCreateUser} disabled={createLoading || !createUsername || !createEmail || !createPassword}>
                  {createLoading ? (
                    <>
                      <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                      {t('userManagement.createDialog.creating')}
                    </>
                  ) : (
                    <>
                      <UserPlus className="mr-2 h-4 w-4" />
                      {t('userManagement.createDialog.submit')}
                    </>
                  )}
                </Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>

          <Dialog open={inviteDialogOpen} onOpenChange={setInviteDialogOpen}>
            <DialogTrigger asChild>
              <Button size="lg" className="shadow-md">
                <Mail className="h-4 w-4 mr-2" />
                {t('userManagement.buttons.inviteUser')}
              </Button>
            </DialogTrigger>
            <DialogContent>
              <DialogHeader>
                <DialogTitle>{t('userManagement.inviteDialog.title')}</DialogTitle>
                <DialogDescription>
                  {t('userManagement.inviteDialog.description')}
                </DialogDescription>
              </DialogHeader>
              <div className="space-y-4 py-4">
                <div className="space-y-2">
                  <Label htmlFor="email">{t('userManagement.inviteDialog.emailLabel')}</Label>
                  <Input
                    id="email"
                    type="email"
                    value={inviteEmail}
                    onChange={(e) => setInviteEmail(e.target.value)}
                    placeholder={t('userManagement.createDialog.emailPlaceholder')}
                    required
                    disabled={inviteLoading}
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="role">{t('userManagement.inviteDialog.roleLabel')}</Label>
                  <Select
                    value={inviteRole}
                    onValueChange={(value: any) => setInviteRole(value)}
                    disabled={inviteLoading}
                  >
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="admin">{t('userManagement.createDialog.roleOptions.admin', { role: t('common:roles.admin') })}</SelectItem>
                      <SelectItem value="standard">{t('userManagement.createDialog.roleOptions.standard', { role: t('common:roles.standard') })}</SelectItem>
                      <SelectItem value="read_only">{t('userManagement.createDialog.roleOptions.readOnly', { role: t('common:roles.read_only') })}</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                {inviteError && (
                  <div className="text-sm text-destructive bg-destructive/10 p-3 rounded-lg border border-destructive/20">
                    {inviteError}
                  </div>
                )}
              </div>
              <DialogFooter>
                <Button
                  variant="outline"
                  onClick={() => setInviteDialogOpen(false)}
                  disabled={inviteLoading}
                >
                  {t('userManagement.inviteDialog.cancel')}
                </Button>
                <Button onClick={handleInviteUser} disabled={inviteLoading || !inviteEmail}>
                  {inviteLoading ? (
                    <>
                      <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                      {t('userManagement.inviteDialog.sending')}
                    </>
                  ) : (
                    <>
                      <Mail className="mr-2 h-4 w-4" />
                      {t('userManagement.inviteDialog.submit')}
                    </>
                  )}
                </Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>
        </div>
      </div>

      <Card className="border-border/60 shadow-none">
        <CardHeader className="bg-muted/30 border-b border-border/40 -mt-4 -mb-4 pt-4 pb-3">
          <CardTitle className="text-sm font-bold">{t('userManagement.activeUsersCard.title')}</CardTitle>
          <CardDescription>{t('userManagement.activeUsersCard.description')}</CardDescription>
        </CardHeader>
        <CardContent>
          {users.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-12">
              <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-muted/60 mb-3">
                <UserPlus className="h-7 w-7 text-muted-foreground" />
              </div>
              <h3 className="text-base font-semibold mb-1">{t('userManagement.activeUsersCard.empty.title')}</h3>
              <p className="text-sm text-muted-foreground">{t('userManagement.activeUsersCard.empty.description')}</p>
            </div>
          ) : (
            <Table className="[&_th:first-child]:pl-0 [&_td:first-child]:pl-0 [&_th:last-child]:pr-0 [&_td:last-child]:pr-0">
              <TableHeader>
                <TableRow>
                  <TableHead>{t('userManagement.activeUsersCard.table.status')}</TableHead>
                  <TableHead>{t('userManagement.activeUsersCard.table.username')}</TableHead>
                  <TableHead>{t('userManagement.activeUsersCard.table.email')}</TableHead>
                  <TableHead>{t('userManagement.activeUsersCard.table.fullName')}</TableHead>
                  <TableHead>{t('userManagement.activeUsersCard.table.role')}</TableHead>
                  <TableHead>{t('userManagement.activeUsersCard.table.joined')}</TableHead>
                  <TableHead className="text-right">{t('userManagement.activeUsersCard.table.actions')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {users.map((user) => (
                  <TableRow key={user.id}>
                    <TableCell>
                      {user.is_active ? (
                        <CheckCircle2 className="h-4 w-4" style={{ color: 'var(--risk-low)' }} />
                      ) : (
                        <XCircle className="h-4 w-4 text-muted-foreground" />
                      )}
                    </TableCell>
                    <TableCell className="font-medium max-w-[160px] truncate" title={user.username}>{user.username}</TableCell>
                    <TableCell className="max-w-[220px] truncate" title={user.email}>{user.email}</TableCell>
                    <TableCell className="text-muted-foreground max-w-[160px] truncate">
                      {user.full_name || '—'}
                    </TableCell>
                    <TableCell>
                      <Badge variant={getRoleBadgeVariant(user.role)} className="text-[10px] uppercase tracking-wide font-bold">
                        {getRoleLabel(user.role)}
                      </Badge>
                    </TableCell>
                    <TableCell className="text-muted-foreground">
                      {formatDate(user.created_at)}
                    </TableCell>
                    <TableCell className="text-right">
                      <div className="flex justify-end gap-2">
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => openEditDialog(user)}
                        >
                          <Pencil className="h-4 w-4 mr-2" />
                          {t('userManagement.activeUsersCard.edit')}
                        </Button>
                        {currentUser?.id !== user.id && (
                          <Button
                            variant="ghost"
                            size="sm"
                            className="text-destructive hover:text-destructive hover:bg-destructive/10"
                            onClick={() => {
                              setUserToDelete(user);
                              setDeleteDialogOpen(true);
                            }}
                          >
                            <Trash2 className="h-4 w-4 mr-2" />
                            {t('userManagement.activeUsersCard.delete')}
                          </Button>
                        )}
                      </div>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      <Card className="border-border/60 shadow-none">
        <CardHeader className="bg-muted/30 border-b border-border/40 -mt-4 -mb-4 pt-4 pb-3">
          <CardTitle className="text-sm font-bold">{t('userManagement.pendingInvitationsCard.title')}</CardTitle>
          <CardDescription>
            {t('userManagement.pendingInvitationsCard.description')}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {invitations.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-12">
              <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-muted/60 mb-3">
                <Mail className="h-7 w-7 text-muted-foreground" />
              </div>
              <h3 className="text-base font-semibold mb-1">{t('userManagement.pendingInvitationsCard.empty.title')}</h3>
              <p className="text-sm text-muted-foreground">{t('userManagement.pendingInvitationsCard.empty.description')}</p>
            </div>
          ) : (
            <Table className="[&_th:first-child]:pl-0 [&_td:first-child]:pl-0 [&_th:last-child]:pr-0 [&_td:last-child]:pr-0">
              <TableHeader>
                <TableRow>
                  <TableHead>{t('userManagement.pendingInvitationsCard.table.email')}</TableHead>
                  <TableHead>{t('userManagement.pendingInvitationsCard.table.role')}</TableHead>
                  <TableHead>{t('userManagement.pendingInvitationsCard.table.sent')}</TableHead>
                  <TableHead>{t('userManagement.pendingInvitationsCard.table.expires')}</TableHead>
                  <TableHead className="text-right">{t('userManagement.pendingInvitationsCard.table.actions')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {invitations.map((invitation) => (
                  <TableRow key={invitation.id}>
                    <TableCell className="font-medium max-w-[260px] truncate" title={invitation.email}>{invitation.email}</TableCell>
                    <TableCell>
                      <Badge variant={getRoleBadgeVariant(invitation.role)} className="text-[10px] uppercase tracking-wide font-bold">
                        {getRoleLabel(invitation.role)}
                      </Badge>
                    </TableCell>
                    <TableCell className="text-muted-foreground">
                      {formatDate(invitation.created_at)}
                    </TableCell>
                    <TableCell className="text-muted-foreground">
                      {formatDate(invitation.expires_at)}
                    </TableCell>
                    <TableCell className="text-right">
                      <div className="flex justify-end gap-2">
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => handleResendInvitation(invitation.id)}
                        >
                          <RefreshCw className="h-3 w-3 mr-1" />
                          {t('userManagement.pendingInvitationsCard.resend')}
                        </Button>
                        <Button
                          variant="destructive"
                          size="sm"
                          onClick={() => handleRevokeInvitation(invitation.id)}
                        >
                          <Trash2 className="h-3 w-3 mr-1" />
                          {t('userManagement.pendingInvitationsCard.revoke')}
                        </Button>
                      </div>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      <GroupsSection />

      <Dialog open={editDialogOpen} onOpenChange={setEditDialogOpen}>
        <DialogContent className="!max-w-xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{t('userManagement.editDialog.title', { username: editingUser?.username })}</DialogTitle>
            <DialogDescription>
              {t('userManagement.editDialog.description')}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-4">
            <div className="space-y-2">
              <Label htmlFor="edit-username">{t('userManagement.editDialog.usernameLabel')}</Label>
              <Input
                id="edit-username"
                value={editUsername}
                onChange={(e) => setEditUsername(e.target.value)}
                placeholder={t('userManagement.createDialog.usernamePlaceholder')}
                disabled={editLoading}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="edit-email">{t('userManagement.editDialog.emailLabel')}</Label>
              <Input
                id="edit-email"
                type="email"
                value={editEmail}
                onChange={(e) => setEditEmail(e.target.value)}
                placeholder={t('userManagement.createDialog.emailPlaceholder')}
                disabled={editLoading}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="edit-fullname">{t('userManagement.editDialog.fullNameLabel')}</Label>
              <Input
                id="edit-fullname"
                value={editFullName}
                onChange={(e) => setEditFullName(e.target.value)}
                placeholder={t('userManagement.createDialog.fullNamePlaceholder')}
                disabled={editLoading}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="edit-password">{t('userManagement.editDialog.passwordLabel')}</Label>
              <Input
                id="edit-password"
                type="password"
                value={editPassword}
                onChange={(e) => setEditPassword(e.target.value)}
                placeholder={t('userManagement.editDialog.passwordPlaceholder')}
                disabled={editLoading}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="edit-role">{t('userManagement.editDialog.roleLabel')}</Label>
              <Select
                value={editRole}
                onValueChange={(value: any) => setEditRole(value)}
                disabled={editLoading}
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="admin">{t('userManagement.createDialog.roleOptions.admin', { role: t('common:roles.admin') })}</SelectItem>
                  <SelectItem value="standard">{t('userManagement.createDialog.roleOptions.standard', { role: t('common:roles.standard') })}</SelectItem>
                  <SelectItem value="read_only">{t('userManagement.createDialog.roleOptions.readOnly', { role: t('common:roles.read_only') })}</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label htmlFor="edit-active">{t('userManagement.editDialog.statusLabel')}</Label>
              <Select
                value={editIsActive ? 'active' : 'inactive'}
                onValueChange={(value) => setEditIsActive(value === 'active')}
                disabled={editLoading}
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="active">{t('userManagement.editDialog.statusActive')}</SelectItem>
                  <SelectItem value="inactive">{t('userManagement.editDialog.statusInactive')}</SelectItem>
                </SelectContent>
              </Select>
            </div>
            {editError && (
              <div className="text-sm text-destructive bg-destructive/10 p-3 rounded-lg border border-destructive/20">
                {editError}
              </div>
            )}
          </div>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => {
                setEditDialogOpen(false);
                setEditingUser(null);
              }}
              disabled={editLoading}
            >
              {t('userManagement.editDialog.cancel')}
            </Button>
            <Button onClick={handleEditUser} disabled={editLoading}>
              {editLoading ? (
                <>
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  {t('userManagement.editDialog.saving')}
                </>
              ) : (
                <>
                  <RefreshCw className="mr-2 h-4 w-4" />
                  {t('userManagement.editDialog.submit')}
                </>
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog open={deleteDialogOpen} onOpenChange={setDeleteDialogOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle className="flex items-center text-destructive">
              <AlertTriangle className="h-5 w-5 mr-2" />
              {t('userManagement.deleteDialog.title')}
            </AlertDialogTitle>
            <AlertDialogDescription>
              <Trans
                i18nKey="userManagement.deleteDialog.description"
                t={t}
                values={{ username: userToDelete?.username }}
                components={{ strong: <strong /> }}
              />
              <br /><br />
              {t('userManagement.deleteDialog.warning')}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={editLoading}>{t('userManagement.deleteDialog.cancel')}</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={(e) => {
                e.preventDefault();
                handleDeleteUser();
              }}
              disabled={editLoading}
            >
              {editLoading ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : <Trash2 className="h-4 w-4 mr-2" />}
              {t('userManagement.deleteDialog.submit')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
