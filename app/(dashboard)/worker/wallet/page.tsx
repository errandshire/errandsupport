"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { useAuth } from "@/hooks/use-auth";
import { WalletService } from "@/lib/wallet.service";
import { paystackProxy } from "@/lib/paystack-client";
import { generatePaymentReference } from "@/lib/utils";
import { COLLECTIONS, ID } from "@/lib/api";
import { ApiService } from "@/lib/api";
import { requestWithdrawOtp, submitWithdrawal } from "@/lib/withdraw-client";
import { useFees } from "@/hooks/use-fees";
import type { Wallet, WalletTransaction, BankAccount, Withdrawal } from "@/lib/types";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Wallet as WalletIcon, Plus, ArrowUpRight, ArrowDownRight, Loader2, Eye, EyeOff, Building2, Trash2 } from "lucide-react";
import { toast } from "sonner";

export default function WorkerWalletPage() {
  const { user, isAuthenticated, loading } = useAuth();
  const router = useRouter();

  const [wallet, setWallet] = React.useState<Wallet | null>(null);
  const [transactions, setTransactions] = React.useState<WalletTransaction[]>([]);
  const [bankAccounts, setBankAccounts] = React.useState<BankAccount[]>([]);
  const [banks, setBanks] = React.useState<Array<{ name: string; code: string }>>([]);
  const [isLoadingWallet, setIsLoadingWallet] = React.useState(true);
  const [showBalance, setShowBalance] = React.useState(true);

  // Withdraw modal
  const [showWithdrawModal, setShowWithdrawModal] = React.useState(false);
  const [withdrawAmount, setWithdrawAmount] = React.useState('');
  const { withdrawalFeePercent } = useFees();
  const [withdrawOtp, setWithdrawOtp] = React.useState('');
  const [otpSent, setOtpSent] = React.useState(false);
  const [maskedEmail, setMaskedEmail] = React.useState('');
  const [selectedBankAccount, setSelectedBankAccount] = React.useState('');
  const [isProcessingWithdraw, setIsProcessingWithdraw] = React.useState(false);

  // Add bank modal
  const [showAddBankModal, setShowAddBankModal] = React.useState(false);
  const [newBank, setNewBank] = React.useState({
    accountNumber: '',
    bankCode: '',
    accountName: ''
  });
  const [isVerifyingAccount, setIsVerifyingAccount] = React.useState(false);
  const [isAddingBank, setIsAddingBank] = React.useState(false);
  const [isDeletingBank, setIsDeletingBank] = React.useState<string | null>(null);
  const [isSettingDefault, setIsSettingDefault] = React.useState<string | null>(null);

  // Delete confirmation modal
  const [showDeleteModal, setShowDeleteModal] = React.useState(false);
  const [bankToDelete, setBankToDelete] = React.useState<BankAccount | null>(null);

  React.useEffect(() => {
    if (loading) return;

    if (!isAuthenticated || !user) {
      router.replace("/login?callbackUrl=/worker/wallet");
      return;
    }

    if (user.role !== "worker") {
      router.replace(`/${user.role}`);
      return;
    }

    loadWalletData();
    loadBanks();
  }, [loading, isAuthenticated, user, router]);

  const loadWalletData = async () => {
    if (!user) return;

    try {
      setIsLoadingWallet(true);
      const [walletData, transactionsData, bankAccountsData] = await Promise.all([
        WalletService.getOrCreateWallet(user.$id),
        WalletService.getTransactions(user.$id, 50),
        loadBankAccounts()
      ]);

      setWallet(walletData);
      setTransactions(transactionsData);
    } catch (error) {
      console.error('Error loading wallet:', error);
      toast.error('Failed to load wallet data');
    } finally {
      setIsLoadingWallet(false);
    }
  };

  const loadBankAccounts = async (): Promise<BankAccount[]> => {
    if (!user) return [];

    try {
      const response = await ApiService.request<BankAccount[]>(
        `/bank-accounts?filter_userId=${user.$id}`
      );
      setBankAccounts(response || []);
      return response || [];
    } catch (error) {
      console.error('Error loading bank accounts:', error);
      return [];
    }
  };

  const loadBanks = async () => {
    try {
      const bankList = await paystackProxy('getBanks');
      // Deduplicate banks by code (Paystack API sometimes returns duplicates)
      const uniqueBanks = bankList.reduce((acc: Array<{ name: string; code: string }>, bank: { name: string; code: string }) => {
        if (!acc.find(b => b.code === bank.code)) {
          acc.push(bank);
        }
        return acc;
      }, []);
      setBanks(uniqueBanks);
    } catch (error) {
      console.error('Error loading banks:', error);
    }
  };

  const handleVerifyAccount = async () => {
    if (!newBank.accountNumber || !newBank.bankCode) {
      toast.error('Please enter account number and select bank');
      return;
    }

    // Validate account number format (should be 10 digits)
    if (newBank.accountNumber.length !== 10 || !/^\d+$/.test(newBank.accountNumber)) {
      toast.error('Account number must be exactly 10 digits');
      return;
    }

    try {
      setIsVerifyingAccount(true);
      const result = await paystackProxy('verifyBankAccount', {
        accountNumber: newBank.accountNumber,
        bankCode: newBank.bankCode
      });

      setNewBank(prev => ({
        ...prev,
        accountName: result.accountName
      }));

      toast.success(`Account verified: ${result.accountName}`);
    } catch (error) {
      console.error('Verification error:', error);
      const errorMessage = error instanceof Error ? error.message : 'Failed to verify account';

      // Provide helpful feedback based on error
      if (errorMessage.includes('Could not resolve')) {
        toast.error('Account not found. Please check your account number and bank selection.');
      } else if (errorMessage.includes('parameters')) {
        toast.error('Invalid account details. Ensure the account number matches the selected bank.');
      } else {
        toast.error(errorMessage);
      }
    } finally {
      setIsVerifyingAccount(false);
    }
  };

  const handleAddBank = async () => {
    if (!user || !newBank.accountNumber || !newBank.bankCode || !newBank.accountName) {
      toast.error('Please verify account first');
      return;
    }

    try {
      setIsAddingBank(true);

      // Create recipient on Paystack
      const recipient = await paystackProxy('createRecipient', {
        accountNumber: newBank.accountNumber,
        bankCode: newBank.bankCode,
        accountName: newBank.accountName
      });

      // Save to database using VPS API
      const bankName = banks.find(b => b.code === newBank.bankCode)?.name || 'Unknown Bank';

      await ApiService.request('/bank-accounts', {
        method: 'POST',
        body: JSON.stringify({
          $id: ID.unique(),
          userId: user.$id,
          accountNumber: newBank.accountNumber,
          accountName: newBank.accountName,
          bankName,
          bankCode: newBank.bankCode,
          paystackRecipientCode: recipient.recipientCode,
          isDefault: bankAccounts.length === 0,
          createdAt: new Date().toISOString()
        })
      });

      toast.success('Bank account added successfully');
      setShowAddBankModal(false);
      setNewBank({ accountNumber: '', bankCode: '', accountName: '' });
      loadBankAccounts();

    } catch (error) {
      console.error('Add bank error:', error);
      toast.error(error instanceof Error ? error.message : 'Failed to add bank account');
    } finally {
      setIsAddingBank(false);
    }
  };

  const handleSetDefaultBank = async (bankAccountId: string) => {
    if (!user) return;

    try {
      setIsSettingDefault(bankAccountId);

      // Update all accounts: set selected as default, others as non-default using VPS API
      const updatePromises = bankAccounts.map(account =>
        ApiService.request(`/bank-accounts/${account.$id}`, {
          method: 'PUT',
          body: JSON.stringify({
            isDefault: account.$id === bankAccountId
          })
        })
      );

      await Promise.all(updatePromises);

      toast.success('Default account updated');
      loadBankAccounts();
    } catch (error) {
      console.error('Error setting default bank:', error);
      toast.error('Failed to update default account');
    } finally {
      setIsSettingDefault(null);
    }
  };

  const handleDeleteBankClick = (bankAccountId: string) => {
    const account = bankAccounts.find(b => b.$id === bankAccountId);
    if (!account) return;

    setBankToDelete(account);
    setShowDeleteModal(true);
  };

  const confirmDeleteBank = async () => {
    if (!user || !bankToDelete) return;

    try {
      setIsDeletingBank(bankToDelete.$id);

      await ApiService.request(`/bank-accounts/${bankToDelete.$id}`, {
        method: 'DELETE'
      });

      // If deleted account was default and there are other accounts, set first one as default using VPS API
      if (bankToDelete.isDefault && bankAccounts.length > 1) {
        const remainingAccounts = bankAccounts.filter(b => b.$id !== bankToDelete.$id);
        if (remainingAccounts.length > 0) {
          await ApiService.request(`/bank-accounts/${remainingAccounts[0].$id}`, {
            method: 'PUT',
            body: JSON.stringify({ isDefault: true })
          });
        }
      }

      toast.success('Bank account deleted');
      setShowDeleteModal(false);
      setBankToDelete(null);
      loadBankAccounts();
    } catch (error) {
      console.error('Error deleting bank:', error);
      toast.error('Failed to delete account');
    } finally {
      setIsDeletingBank(null);
    }
  };

  const resetWithdrawForm = () => {
    setWithdrawAmount('');
    setSelectedBankAccount('');
    setWithdrawOtp('');
    setOtpSent(false);
    setMaskedEmail('');
  };

  const handleWithdraw = async () => {
    if (!user || !withdrawAmount || !selectedBankAccount) {
      toast.error('Please fill all fields');
      return;
    }

    const amount = parseFloat(withdrawAmount);
    if (isNaN(amount) || amount < 100) {
      toast.error('Minimum withdrawal amount is ₦100');
      return;
    }

    if (!wallet || amount > wallet.balance) {
      toast.error('Insufficient balance');
      return;
    }

    try {
      setIsProcessingWithdraw(true);

      if (!otpSent) {
        const res = await requestWithdrawOtp(user.$id);
        setMaskedEmail(res?.maskedEmail || '');
        setOtpSent(true);
        toast.success('Verification code sent to your email');
        return;
      }

      if (withdrawOtp.length !== 6) {
        toast.error('Enter the 6-digit code sent to your email');
        return;
      }

      const result = await submitWithdrawal({
        userId: user.$id,
        amountInNaira: amount,
        bankAccountId: selectedBankAccount,
        otp: withdrawOtp,
      });

      toast.success(`Withdrawal initiated! ₦${Number(result.netAmount ?? amount).toLocaleString()} will arrive in your account shortly (₦${Number(result.fee ?? 0).toLocaleString()} fee).`);
      setShowWithdrawModal(false);
      resetWithdrawForm();
      loadWalletData();

    } catch (error) {
      console.error('Withdrawal error:', error);
      toast.error(error instanceof Error ? error.message : 'Failed to process withdrawal');
    } finally {
      setIsProcessingWithdraw(false);
    }
  };

  if (loading || !user) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <Loader2 className="h-8 w-8 animate-spin text-primary" />
      </div>
    );
  }

  return (
    <div className="container mx-auto px-4 py-8 max-w-6xl">
      <div className="mb-8">
        <h1 className="text-3xl font-bold">My Wallet</h1>
        <p className="text-gray-600 mt-2">View your earnings and withdraw funds</p>
      </div>

      {isLoadingWallet ? (
        <div className="flex items-center justify-center py-12">
          <Loader2 className="h-8 w-8 animate-spin text-primary" />
        </div>
      ) : (
        <div className="grid gap-6">
          {/* Balance Card */}
          <Card className="bg-gradient-to-br from-green-500 to-green-700 text-white">
            <CardHeader>
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <WalletIcon className="h-5 w-5" />
                  <CardTitle className="text-white">Wallet Balance</CardTitle>
                </div>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => setShowBalance(!showBalance)}
                  className="text-white hover:bg-white/20"
                >
                  {showBalance ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </Button>
              </div>
            </CardHeader>
            <CardContent>
              <div className="space-y-4">
                <div>
                  <p className="text-green-100 text-sm">Available Balance</p>
                  <p className="text-4xl font-bold mt-1">
                    {showBalance ? `₦${(wallet?.balance ?? 0).toLocaleString()}` : '••••••'}
                  </p>
                </div>

                <div className="pt-4 border-t border-green-400/30">
                  <Button
                    onClick={() => setShowWithdrawModal(true)}
                    disabled={!wallet || wallet.balance < 100 || bankAccounts.length === 0}
                    className="w-full bg-white text-green-700 hover:bg-green-50"
                  >
                    <ArrowUpRight className="h-4 w-4 mr-2" />
                    Withdraw Money
                  </Button>
                  {bankAccounts.length === 0 && (
                    <p className="text-green-100 text-xs mt-2 text-center">
                      Add a bank account to withdraw
                    </p>
                  )}
                </div>
              </div>
            </CardContent>
          </Card>

          {/* Stats */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <Card>
              <CardHeader className="pb-3">
                <CardDescription>Total Earned</CardDescription>
              </CardHeader>
              <CardContent>
                <p className="text-2xl font-bold">₦{(wallet?.totalEarned ?? 0).toLocaleString() || '0'}</p>
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="pb-3">
                <CardDescription>Bank Accounts</CardDescription>
              </CardHeader>
              <CardContent>
                <div className="flex items-center justify-between">
                  <p className="text-2xl font-bold">{bankAccounts.length}</p>
                  <Button size="sm" variant="outline" onClick={() => setShowAddBankModal(true)}>
                    <Plus className="h-4 w-4 mr-1" />
                    Add
                  </Button>
                </div>
              </CardContent>
            </Card>
          </div>

          {/* Bank Accounts */}
          {bankAccounts.length > 0 && (
            <Card>
              <CardHeader>
                <CardTitle>Saved Bank Accounts</CardTitle>
                <CardDescription>Manage your withdrawal accounts</CardDescription>
              </CardHeader>
              <CardContent>
                <div className="space-y-3">
                  {bankAccounts.map((account) => (
                    <div key={account.$id} className="flex items-center justify-between p-4 border rounded-lg">
                      <div className="flex items-center gap-3">
                        <div className="p-2 bg-blue-100 text-blue-600 rounded-full">
                          <Building2 className="h-4 w-4" />
                        </div>
                        <div>
                          <p className="font-medium">{account.bankName}</p>
                          <p className="text-sm text-gray-600">{account.accountNumber} - {account.accountName}</p>
                        </div>
                      </div>
                      <div className="flex items-center gap-2">
                        {account.isDefault ? (
                          <span className="text-xs bg-green-100 text-green-700 px-3 py-1 rounded-full font-medium">Default</span>
                        ) : (
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => handleSetDefaultBank(account.$id)}
                            disabled={isSettingDefault === account.$id}
                          >
                            {isSettingDefault === account.$id ? (
                              <Loader2 className="h-3 w-3 animate-spin" />
                            ) : (
                              'Set as Default'
                            )}
                          </Button>
                        )}
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => handleDeleteBankClick(account.$id)}
                          className="text-red-600 hover:text-red-700 hover:bg-red-50"
                        >
                          <Trash2 className="h-4 w-4" />
                        </Button>
                      </div>
                    </div>
                  ))}
                </div>
              </CardContent>
            </Card>
          )}

          {/* Transactions */}
          <Card>
            <CardHeader>
              <CardTitle>Recent Transactions</CardTitle>
            </CardHeader>
            <CardContent>
              {transactions.length === 0 ? (
                <div className="text-center py-8 text-gray-500">
                  <WalletIcon className="h-12 w-12 mx-auto mb-3 opacity-50" />
                  <p>No transactions yet</p>
                </div>
              ) : (
                <div className="space-y-3">
                  {transactions.map((tx) => (
                    <div
                      key={tx.$id}
                      className="flex items-center justify-between p-4 border rounded-lg"
                    >
                      <div className="flex items-center gap-3">
                        <div className={`p-2 rounded-full ${
                          tx.type === 'booking_release' ? 'bg-green-100 text-green-600' :
                          tx.type === 'withdraw' ? 'bg-blue-100 text-blue-600' :
                          'bg-gray-100 text-gray-600'
                        }`}>
                          {tx.type === 'booking_release' ? (
                            <ArrowDownRight className="h-4 w-4" />
                          ) : (
                            <ArrowUpRight className="h-4 w-4" />
                          )}
                        </div>
                        <div>
                          <p className="font-medium">{tx.description}</p>
                          <p className="text-sm text-gray-500">
                            {new Date(tx.createdAt).toLocaleDateString('en-NG', {
                              year: 'numeric',
                              month: 'short',
                              day: 'numeric',
                              hour: '2-digit',
                              minute: '2-digit'
                            })}
                          </p>
                        </div>
                      </div>
                      <div className="text-right">
                        <p className={`font-semibold ${
                          tx.type === 'booking_release' ? 'text-green-600' : 'text-red-600'
                        }`}>
                          {tx.type === 'booking_release' ? '+' : '-'}₦{(tx.amount ?? 0).toLocaleString()}
                        </p>
                        <p className="text-sm text-gray-500 capitalize">{tx.status}</p>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
        </div>
      )}

      {/* Withdraw Modal */}
      <Dialog open={showWithdrawModal} onOpenChange={(open) => { setShowWithdrawModal(open); if (!open) resetWithdrawForm(); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Withdraw Funds</DialogTitle>
            <DialogDescription>
              Transfer money to your bank account
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4 py-4">
            <div>
              <Label>Bank Account</Label>
              <Select value={selectedBankAccount} onValueChange={setSelectedBankAccount}>
                <SelectTrigger className="mt-2">
                  <SelectValue placeholder="Select bank account" />
                </SelectTrigger>
                <SelectContent>
                  {bankAccounts.map((account) => (
                    <SelectItem key={account.$id} value={account.$id}>
                      {account.bankName} - {account.accountNumber}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div>
              <Label htmlFor="withdraw-amount">Amount (₦)</Label>
              <Input
                id="withdraw-amount"
                type="number"
                placeholder="Minimum ₦100"
                value={withdrawAmount}
                onChange={(e) => setWithdrawAmount(e.target.value)}
                min="100"
                max={wallet?.balance}
                className="mt-2"
              />
              <p className="text-sm text-gray-500 mt-1">
                Available: ₦{(wallet?.balance ?? 0).toLocaleString()}
              </p>
              {parseFloat(withdrawAmount) >= 100 && (
                <div className="mt-2 p-3 bg-orange-50 border border-orange-200 rounded text-sm">
                  <p className="text-orange-800">
                    Withdrawal fee ({withdrawalFeePercent}%): <strong>₦{(Math.round(parseFloat(withdrawAmount) * withdrawalFeePercent) / 100).toLocaleString()}</strong>
                  </p>
                  <p className="text-orange-900 font-semibold mt-1">
                    You'll receive: <strong>₦{(parseFloat(withdrawAmount) - Math.round(parseFloat(withdrawAmount) * withdrawalFeePercent) / 100).toLocaleString()}</strong>
                  </p>
                </div>
              )}
            </div>

            {otpSent && (
              <div>
                <Label htmlFor="withdraw-otp">Verification code</Label>
                <Input
                  id="withdraw-otp"
                  inputMode="numeric"
                  maxLength={6}
                  placeholder="6-digit code"
                  value={withdrawOtp}
                  onChange={(e) => setWithdrawOtp(e.target.value.replace(/\D/g, ''))}
                  className="mt-2 tracking-widest"
                  autoFocus
                />
                <p className="text-sm text-gray-500 mt-1">
                  We emailed a code to {maskedEmail || 'your email'}. It expires in 10 minutes.
                </p>
              </div>
            )}
          </div>

          <DialogFooter>
            <Button variant="outline" onClick={() => setShowWithdrawModal(false)}>
              Cancel
            </Button>
            <Button onClick={handleWithdraw} disabled={isProcessingWithdraw}>
              {isProcessingWithdraw ? (
                <>
                  <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                  Processing...
                </>
              ) : (
                otpSent ? 'Confirm Withdrawal' : 'Send Verification Code'
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Add Bank Modal */}
      <Dialog open={showAddBankModal} onOpenChange={setShowAddBankModal}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Add Bank Account</DialogTitle>
            <DialogDescription>
              Add your bank account for withdrawals
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4 py-4">
            <div>
              <Label>Bank</Label>
              <Select
                value={newBank.bankCode}
                onValueChange={(value) => setNewBank(prev => ({ ...prev, bankCode: value }))}
              >
                <SelectTrigger className="mt-2">
                  <SelectValue placeholder="Select your bank" />
                </SelectTrigger>
                <SelectContent>
                  {banks.map((bank) => (
                    <SelectItem key={bank.code} value={bank.code}>
                      {bank.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div>
              <Label htmlFor="account-number">Account Number</Label>
              <div className="flex gap-2 mt-2">
                <Input
                  id="account-number"
                  placeholder="0123456789"
                  value={newBank.accountNumber}
                  onChange={(e) => setNewBank(prev => ({ ...prev, accountNumber: e.target.value }))}
                  maxLength={10}
                />
                <Button
                  onClick={handleVerifyAccount}
                  disabled={isVerifyingAccount || !newBank.accountNumber || !newBank.bankCode}
                >
                  {isVerifyingAccount ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    'Verify'
                  )}
                </Button>
              </div>
            </div>

            {newBank.accountName && (
              <div className="p-3 bg-green-50 border border-green-200 rounded">
                <p className="text-sm font-medium text-green-900">{newBank.accountName}</p>
              </div>
            )}
          </div>

          <DialogFooter>
            <Button variant="outline" onClick={() => {
              setShowAddBankModal(false);
              setNewBank({ accountNumber: '', bankCode: '', accountName: '' });
            }}>
              Cancel
            </Button>
            <Button
              onClick={handleAddBank}
              disabled={isAddingBank || !newBank.accountName}
            >
              {isAddingBank ? (
                <>
                  <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                  Adding...
                </>
              ) : (
                'Add Bank'
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Delete Bank Confirmation Modal */}
      <Dialog open={showDeleteModal} onOpenChange={setShowDeleteModal}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Delete Bank Account</DialogTitle>
            <DialogDescription>
              Are you sure you want to delete this bank account?
            </DialogDescription>
          </DialogHeader>

          {bankToDelete && (
            <div className="py-4">
              <div className="p-4 border rounded-lg bg-gray-50">
                <p className="font-medium text-gray-900">{bankToDelete.bankName}</p>
                <p className="text-sm text-gray-600 mt-1">
                  {bankToDelete.accountNumber} - {bankToDelete.accountName}
                </p>
                {bankToDelete.isDefault && (
                  <p className="text-xs text-amber-600 mt-2">
                    ⚠️ This is your default account. The first remaining account will be set as default.
                  </p>
                )}
              </div>
            </div>
          )}

          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => {
                setShowDeleteModal(false);
                setBankToDelete(null);
              }}
              disabled={isDeletingBank !== null}
            >
              Cancel
            </Button>
            <Button
              variant="destructive"
              onClick={confirmDeleteBank}
              disabled={isDeletingBank !== null}
            >
              {isDeletingBank ? (
                <>
                  <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                  Deleting...
                </>
              ) : (
                'Delete Account'
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
