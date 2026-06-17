import { useState, useEffect, useRef } from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Badge } from "@/components/ui/badge";
import { Store, MapPin, Plus, Edit, Trash2, Monitor, Upload, Download, FileJson, FileSpreadsheet } from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { authenticatedRequest } from "@/lib/auth";
import AdaptiveLayout from "@/components/adaptive-layout";
import KioskHealthGrid from "@/components/kpi/KioskHealthGrid";
import VersionDistributionChart from "@/components/kpi/VersionDistributionChart";
import { BarChart3 } from "lucide-react";

interface StoreData {
  id: number;
  storeNumber: string;
  name: string;
  location?: string;
  address?: string;
  city?: string;
  state?: string;
  zipCode?: string;
  country?: string;
  phoneNumber?: string;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}

interface KioskData {
  id: number;
  kioskNumber: string;
  storeId: number;
  name: string;
  location?: string;
  deviceType?: string;
  ipAddress?: string;
  isActive: boolean;
  lastCheckIn?: Date;
  createdAt: Date;
  updatedAt: Date;
}

export default function StoreKioskManagement() {
  const { toast } = useToast();
  
  const [stores, setStores] = useState<StoreData[]>([]);
  const [kiosks, setKiosks] = useState<KioskData[]>([]);
  const [loading, setLoading] = useState(true);
  
  // Pagination State
  const [storePage, setStorePage] = useState(1);
  const [kioskPage, setKioskPage] = useState(1);
  const ITEMS_PER_PAGE = 10;
  
  // Multi-select state
  const [selectedStores, setSelectedStores] = useState<number[]>([]);
  const [selectedKiosks, setSelectedKiosks] = useState<number[]>([]);
  
  const [storeDialogOpen, setStoreDialogOpen] = useState(false);
  const [kioskDialogOpen, setKioskDialogOpen] = useState(false);
  const [editingStore, setEditingStore] = useState<StoreData | null>(null);
  const [editingKiosk, setEditingKiosk] = useState<KioskData | null>(null);

  // Bulk Upload State
  const [bulkUploadDialogOpen, setBulkUploadDialogOpen] = useState(false);
  const [bulkUploadType, setBulkUploadType] = useState<"stores" | "kiosks">("stores");
  const [bulkUploadFile, setBulkUploadFile] = useState<File | null>(null);
  const [isUploading, setIsUploading] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  
  const [storeForm, setStoreForm] = useState({
    storeNumber: "",
    name: "",
    location: "",
    address: "",
    city: "",
    state: "",
    zipCode: "",
    country: "USA",
    phoneNumber: "",
    isActive: true,
  });
  
  const [kioskForm, setKioskForm] = useState({
    kioskNumber: "",
    storeId: 0,
    name: "",
    location: "",
    deviceType: "",
    ipAddress: "",
    isActive: true,
  });

  useEffect(() => {
    fetchStores();
    fetchKiosks();
  }, []);

  const fetchStores = async () => {
    try {
      const data = await authenticatedRequest("GET", "/api/stores");
      setStores(data);
    } catch (error) {
      toast({
        variant: "destructive",
        title: "Error",
        description: "Failed to fetch stores",
      });
    } finally {
      setLoading(false);
    }
  };

  const fetchKiosks = async () => {
    try {
      const data = await authenticatedRequest("GET", "/api/kiosks");
      setKiosks(data);
    } catch (error) {
      toast({
        variant: "destructive",
        title: "Error",
        description: "Failed to fetch kiosks",
      });
    }
  };

  const handleCreateStore = () => {
    setEditingStore(null);
    setStoreForm({
      storeNumber: "",
      name: "",
      location: "",
      address: "",
      city: "",
      state: "",
      zipCode: "",
      country: "USA",
      phoneNumber: "",
      isActive: true,
    });
    setStoreDialogOpen(true);
  };

  const handleEditStore = (store: StoreData) => {
    setEditingStore(store);
    setStoreForm({
      storeNumber: store.storeNumber,
      name: store.name,
      location: store.location || "",
      address: store.address || "",
      city: store.city || "",
      state: store.state || "",
      zipCode: store.zipCode || "",
      country: store.country || "USA",
      phoneNumber: store.phoneNumber || "",
      isActive: store.isActive,
    });
    setStoreDialogOpen(true);
  };

  const handleSaveStore = async () => {
    try {
      if (editingStore) {
        await authenticatedRequest("PUT", `/api/stores/${editingStore.id}`, storeForm);
        toast({
          title: "Success",
          description: "Store updated successfully",
        });
      } else {
        await authenticatedRequest("POST", "/api/stores", storeForm);
        toast({
          title: "Success",
          description: "Store created successfully",
        });
      }
      setStoreDialogOpen(false);
      fetchStores();
    } catch (error) {
      toast({
        variant: "destructive",
        title: "Error",
        description: `Failed to ${editingStore ? "update" : "create"} store`,
      });
    }
  };

  const handleDeleteStore = async (id: number) => {
    if (!confirm("Are you sure you want to delete this store?")) return;
    
    try {
      await authenticatedRequest("DELETE", `/api/stores/${id}`);
      toast({
        title: "Success",
        description: "Store deleted successfully",
      });
      fetchStores();
    } catch (error) {
      toast({
        variant: "destructive",
        title: "Error",
        description: "Failed to delete store",
      });
    }
  };

  const handleCreateKiosk = () => {
    setEditingKiosk(null);
    setKioskForm({
      kioskNumber: "",
      storeId: stores[0]?.id || 0,
      name: "",
      location: "",
      deviceType: "",
      ipAddress: "",
      isActive: true,
    });
    setKioskDialogOpen(true);
  };

  const handleEditKiosk = (kiosk: KioskData) => {
    setEditingKiosk(kiosk);
    setKioskForm({
      kioskNumber: kiosk.kioskNumber,
      storeId: kiosk.storeId,
      name: kiosk.name,
      location: kiosk.location || "",
      deviceType: kiosk.deviceType || "",
      ipAddress: kiosk.ipAddress || "",
      isActive: kiosk.isActive,
    });
    setKioskDialogOpen(true);
  };

  const handleSaveKiosk = async () => {
    try {
      if (editingKiosk) {
        await authenticatedRequest("PUT", `/api/kiosks/${editingKiosk.id}`, kioskForm);
        toast({
          title: "Success",
          description: "Kiosk updated successfully",
        });
      } else {
        await authenticatedRequest("POST", "/api/kiosks", kioskForm);
        toast({
          title: "Success",
          description: "Kiosk created successfully",
        });
      }
      setKioskDialogOpen(false);
      fetchKiosks();
    } catch (error) {
      toast({
        variant: "destructive",
        title: "Error",
        description: `Failed to ${editingKiosk ? "update" : "create"} kiosk`,
      });
    }
  };

  const handleDeleteKiosk = async (id: number) => {
    if (!confirm("Are you sure you want to delete this kiosk?")) return;
    
    try {
      await authenticatedRequest("DELETE", `/api/kiosks/${id}`);
      toast({
        title: "Success",
        description: "Kiosk deleted successfully",
      });
      fetchKiosks();
    } catch (error) {
      toast({
        variant: "destructive",
        title: "Error",
        description: "Failed to delete kiosk",
      });
    }
  };

  // Multi-select handlers
  const toggleStoreSelection = (id: number) => {
    setSelectedStores(prev => 
      prev.includes(id) ? prev.filter(storeId => storeId !== id) : [...prev, id]
    );
  };

  const toggleAllStores = () => {
    if (selectedStores.length === stores.length) {
      setSelectedStores([]);
    } else {
      setSelectedStores(stores.map(s => s.id));
    }
  };

  const toggleKioskSelection = (id: number) => {
    setSelectedKiosks(prev => 
      prev.includes(id) ? prev.filter(kioskId => kioskId !== id) : [...prev, id]
    );
  };

  const toggleAllKiosks = () => {
    if (selectedKiosks.length === kiosks.length) {
      setSelectedKiosks([]);
    } else {
      setSelectedKiosks(kiosks.map(k => k.id));
    }
  };

  const handleBulkDeleteStores = async () => {
    if (selectedStores.length === 0) return;
    
    if (!confirm(`Are you sure you want to delete ${selectedStores.length} store(s)?`)) return;
    
    try {
      await Promise.all(
        selectedStores.map(id => authenticatedRequest("DELETE", `/api/stores/${id}`))
      );
      toast({
        title: "Success",
        description: `${selectedStores.length} store(s) deleted successfully`,
      });
      setSelectedStores([]);
      fetchStores();
    } catch (error) {
      toast({
        variant: "destructive",
        title: "Error",
        description: "Failed to delete some stores",
      });
    }
  };

  const handleBulkDeleteKiosks = async () => {
    if (selectedKiosks.length === 0) return;
    
    if (!confirm(`Are you sure you want to delete ${selectedKiosks.length} kiosk(s)?`)) return;
    
    try {
      await Promise.all(
        selectedKiosks.map(id => authenticatedRequest("DELETE", `/api/kiosks/${id}`))
      );
      toast({
        title: "Success",
        description: `${selectedKiosks.length} kiosk(s) deleted successfully`,
      });
      setSelectedKiosks([]);
      fetchKiosks();
    } catch (error) {
      toast({
        variant: "destructive",
        title: "Error",
        description: "Failed to delete some kiosks",
      });
    }
  };

  const getStoreName = (storeId: number) => {
    return stores.find((s) => s.id === storeId)?.name || "Unknown";
  };

  const handleBulkUpload = async () => {
    if (!bulkUploadFile) {
      toast({
        variant: "destructive",
        title: "Validation Error",
        description: "Please select a file to upload.",
      });
      return;
    }

    setIsUploading(true);
    try {
      const text = await bulkUploadFile.text();
      let payload;

      if (bulkUploadFile.name.endsWith('.json')) {
        try {
          payload = JSON.parse(text);
          if (!Array.isArray(payload)) {
            throw new Error("JSON file must contain an array of objects");
          }
        } catch (e) {
          throw new Error("Invalid JSON format");
        }
      } else if (bulkUploadFile.name.endsWith('.csv')) {
        const lines = text.split('\n');
        const headers = lines[0].split(',').map(h => h.trim());
        payload = lines.slice(1).filter(line => line.trim()).map((line, index) => {
          const values = line.split(',').map(v => v.trim());
          const obj: any = {};
          headers.forEach((h, i) => {
            if (values[i] !== undefined && values[i] !== "") {
              if (h === 'storeId') {
                obj[h] = parseInt(values[i], 10);
                if (isNaN(obj[h])) delete obj[h];
              } else if (h === 'isActive') {
                obj[h] = values[i].toLowerCase() === 'true' || values[i] === '1';
              } else {
                obj[h] = values[i];
              }
            }
          });
          return obj;
        });
      } else {
        throw new Error("Unsupported file format. Please use .csv or .json");
      }

      const endpoint = bulkUploadType === "stores" ? "/api/stores/bulk" : "/api/kiosks/bulk";
      const response = await authenticatedRequest("POST", endpoint, payload);
      
      toast({
        title: "Success",
        description: `Successfully uploaded ${response.created || 0} ${bulkUploadType}. ${response.errors?.length ? `${response.errors.length} failed.` : ''}`,
      });
      
      setBulkUploadDialogOpen(false);
      setBulkUploadFile(null);
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
      
      if (bulkUploadType === "stores") {
        fetchStores();
      } else {
        fetchKiosks();
      }
    } catch (error: any) {
      toast({
        variant: "destructive",
        title: "Upload Failed",
        description: error.message || `Failed to upload ${bulkUploadType}`,
      });
    } finally {
      setIsUploading(false);
    }
  };

  const downloadTemplate = (type: "stores" | "kiosks", format: "csv" | "json") => {
    let content = "";
    const filename = `${type}-template.${format}`;
    let mimeType = "text/plain";

    if (type === "stores") {
      if (format === "csv") {
        content = "storeNumber,name,location,address,city,state,zipCode,country,phoneNumber,isActive\nSTORE-001,Main Store,Downtown,123 Main St,Metropolis,NY,10001,USA,555-0100,true\n";
        mimeType = "text/csv";
      } else {
        content = JSON.stringify([{ "storeNumber": "STORE-001", "name": "Main Store", "location": "Downtown", "address": "123 Main St", "city": "Metropolis", "state": "NY", "zipCode": "10001", "country": "USA", "phoneNumber": "555-0100", "isActive": true }], null, 2);
        mimeType = "application/json";
      }
    } else {
      if (format === "csv") {
        content = "kioskNumber,storeId,storeNumber,name,location,deviceType,ipAddress,isActive\nK-001,,STORE-001,Front Entrance,Lobby,Tablet,192.168.1.100,true\n";
        mimeType = "text/csv";
      } else {
        content = JSON.stringify([{ "kioskNumber": "K-001", "storeNumber": "STORE-001", "name": "Front Entrance", "location": "Lobby", "deviceType": "Tablet", "ipAddress": "192.168.1.100", "isActive": true }], null, 2);
        mimeType = "application/json";
      }
    }

    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  if (loading) {
    return (
      <AdaptiveLayout title="Store & Kiosk Management">
        <div className="p-8">Loading...</div>
      </AdaptiveLayout>
    );
  }

  return (
    <AdaptiveLayout title="Store & Kiosk Management" subtitle="Manage stores and kiosks for error log tracking">
      <div className="container mx-auto p-6 space-y-6">
      <Tabs defaultValue="stores" className="w-full">
        <TabsList>
          <TabsTrigger value="stores">
            <Store className="w-4 h-4 mr-2" />
            Stores
          </TabsTrigger>
          <TabsTrigger value="kiosks">
            <Monitor className="w-4 h-4 mr-2" />
            Kiosks
          </TabsTrigger>
          <TabsTrigger value="kpi-insights">
            <BarChart3 className="w-4 h-4 mr-2" />
            KPI Insights
          </TabsTrigger>
        </TabsList>

        <TabsContent value="stores" className="space-y-4">
          <Card>
            <CardHeader>
              <div className="flex justify-between items-center">
                <div>
                  <CardTitle>Stores</CardTitle>
                  <CardDescription>Manage store locations</CardDescription>
                </div>
                <div className="flex gap-2">
                  {selectedStores.length > 0 && (
                    <Button
                      variant="destructive"
                      onClick={handleBulkDeleteStores}
                    >
                      <Trash2 className="w-4 h-4 mr-2" />
                      Delete Selected ({selectedStores.length})
                    </Button>
                  )}
                  <Button variant="secondary" onClick={() => { setBulkUploadType("stores"); setBulkUploadDialogOpen(true); }}>
                    <Upload className="w-4 h-4 mr-2" />
                    Bulk Upload
                  </Button>
                  <Button onClick={handleCreateStore}>
                    <Plus className="w-4 h-4 mr-2" />
                    Add Store
                  </Button>
                </div>
              </div>
            </CardHeader>
            <CardContent>
              {stores.length === 0 ? (
                <div className="text-center py-8 text-muted-foreground">
                  <Store className="w-12 h-12 mx-auto mb-4 opacity-20" />
                  <p>No stores configured</p>
                  <p className="text-sm">Create your first store to get started</p>
                </div>
              ) : (
                <>
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead className="w-12">
                        <Checkbox
                          checked={selectedStores.length === stores.length && stores.length > 0}
                          onCheckedChange={toggleAllStores}
                        />
                      </TableHead>
                      <TableHead>Store Number</TableHead>
                      <TableHead>Name</TableHead>
                      <TableHead>Location</TableHead>
                      <TableHead>City/State</TableHead>
                      <TableHead>Phone</TableHead>
                      <TableHead>Status</TableHead>
                      <TableHead>Actions</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {stores.slice((storePage - 1) * ITEMS_PER_PAGE, storePage * ITEMS_PER_PAGE).map((store) => (
                      <TableRow key={store.id}>
                        <TableCell>
                          <Checkbox
                            checked={selectedStores.includes(store.id)}
                            onCheckedChange={() => toggleStoreSelection(store.id)}
                          />
                        </TableCell>
                        <TableCell className="font-medium">{store.storeNumber}</TableCell>
                        <TableCell>{store.name}</TableCell>
                        <TableCell>{store.location || "-"}</TableCell>
                        <TableCell>
                          {store.city && store.state ? `${store.city}, ${store.state}` : "-"}
                        </TableCell>
                        <TableCell>{store.phoneNumber || "-"}</TableCell>
                        <TableCell>
                          <Badge variant={store.isActive ? "default" : "secondary"}>
                            {store.isActive ? "Active" : "Inactive"}
                          </Badge>
                        </TableCell>
                        <TableCell>
                          <div className="flex gap-2">
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => handleEditStore(store)}
                            >
                              <Edit className="w-4 h-4" />
                            </Button>
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => handleDeleteStore(store.id)}
                            >
                              <Trash2 className="w-4 h-4 text-destructive" />
                            </Button>
                          </div>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
                
                {stores.length > ITEMS_PER_PAGE && (
                  <div className="flex items-center justify-between mt-4">
                    <div className="text-sm text-muted-foreground">
                      Showing {(storePage - 1) * ITEMS_PER_PAGE + 1} to {Math.min(storePage * ITEMS_PER_PAGE, stores.length)} of {stores.length} stores
                    </div>
                    <div className="flex items-center space-x-2">
                      <Button variant="outline" size="sm" onClick={() => setStorePage(p => Math.max(1, p - 1))} disabled={storePage === 1}>Previous</Button>
                      <div className="text-sm border px-3 py-1 rounded-md">{storePage} / {Math.ceil(stores.length / ITEMS_PER_PAGE)}</div>
                      <Button variant="outline" size="sm" onClick={() => setStorePage(p => Math.min(Math.ceil(stores.length / ITEMS_PER_PAGE), p + 1))} disabled={storePage >= Math.ceil(stores.length / ITEMS_PER_PAGE)}>Next</Button>
                    </div>
                  </div>
                )}
                </>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="kiosks" className="space-y-4">
          <Card>
            <CardHeader>
              <div className="flex justify-between items-center">
                <div>
                  <CardTitle>Kiosks</CardTitle>
                  <CardDescription>Manage kiosks within stores</CardDescription>
                </div>
                <div className="flex gap-2">
                  {selectedKiosks.length > 0 && (
                    <Button
                      variant="destructive"
                      onClick={handleBulkDeleteKiosks}
                    >
                      <Trash2 className="w-4 h-4 mr-2" />
                      Delete Selected ({selectedKiosks.length})
                    </Button>
                  )}
                  <Button variant="outline" onClick={() => { setBulkUploadType("kiosks"); setBulkUploadDialogOpen(true); }}>
                    <Upload className="w-4 h-4 mr-2" />
                    Bulk Upload
                  </Button>
                  <Button onClick={handleCreateKiosk} disabled={stores.length === 0}>
                    <Plus className="w-4 h-4 mr-2" />
                    Add Kiosk
                  </Button>
                </div>
              </div>
            </CardHeader>
            <CardContent>
              {kiosks.length === 0 ? (
                <div className="text-center py-8 text-muted-foreground">
                  <Monitor className="w-12 h-12 mx-auto mb-4 opacity-20" />
                  <p>No kiosks configured</p>
                  <p className="text-sm">
                    {stores.length === 0
                      ? "Create a store first, then add kiosks"
                      : "Create your first kiosk to get started"}
                  </p>
                </div>
              ) : (
                <>
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead className="w-12">
                        <Checkbox
                          checked={selectedKiosks.length === kiosks.length && kiosks.length > 0}
                          onCheckedChange={toggleAllKiosks}
                        />
                      </TableHead>
                      <TableHead>Kiosk Number</TableHead>
                      <TableHead>Name</TableHead>
                      <TableHead>Store</TableHead>
                      <TableHead>Location</TableHead>
                      <TableHead>Device Type</TableHead>
                      <TableHead>IP Address</TableHead>
                      <TableHead>Status</TableHead>
                      <TableHead>Actions</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {kiosks.slice((kioskPage - 1) * ITEMS_PER_PAGE, kioskPage * ITEMS_PER_PAGE).map((kiosk) => (
                      <TableRow key={kiosk.id}>
                        <TableCell>
                          <Checkbox
                            checked={selectedKiosks.includes(kiosk.id)}
                            onCheckedChange={() => toggleKioskSelection(kiosk.id)}
                          />
                        </TableCell>
                        <TableCell className="font-medium">{kiosk.kioskNumber}</TableCell>
                        <TableCell>{kiosk.name}</TableCell>
                        <TableCell>{getStoreName(kiosk.storeId)}</TableCell>
                        <TableCell>{kiosk.location || "-"}</TableCell>
                        <TableCell>{kiosk.deviceType || "-"}</TableCell>
                        <TableCell>{kiosk.ipAddress || "-"}</TableCell>
                        <TableCell>
                          <Badge variant={kiosk.isActive ? "default" : "secondary"}>
                            {kiosk.isActive ? "Active" : "Inactive"}
                          </Badge>
                        </TableCell>
                        <TableCell>
                          <div className="flex gap-2">
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => handleEditKiosk(kiosk)}
                            >
                              <Edit className="w-4 h-4" />
                            </Button>
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => handleDeleteKiosk(kiosk.id)}
                            >
                              <Trash2 className="w-4 h-4 text-destructive" />
                            </Button>
                          </div>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
                
                {kiosks.length > ITEMS_PER_PAGE && (
                  <div className="flex items-center justify-between mt-4">
                    <div className="text-sm text-muted-foreground">
                      Showing {(kioskPage - 1) * ITEMS_PER_PAGE + 1} to {Math.min(kioskPage * ITEMS_PER_PAGE, kiosks.length)} of {kiosks.length} kiosks
                    </div>
                    <div className="flex items-center space-x-2">
                      <Button variant="outline" size="sm" onClick={() => setKioskPage(p => Math.max(1, p - 1))} disabled={kioskPage === 1}>Previous</Button>
                      <div className="text-sm border px-3 py-1 rounded-md">{kioskPage} / {Math.ceil(kiosks.length / ITEMS_PER_PAGE)}</div>
                      <Button variant="outline" size="sm" onClick={() => setKioskPage(p => Math.min(Math.ceil(kiosks.length / ITEMS_PER_PAGE), p + 1))} disabled={kioskPage >= Math.ceil(kiosks.length / ITEMS_PER_PAGE)}>Next</Button>
                    </div>
                  </div>
                )}
                </>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="kpi-insights" className="space-y-6">
          <KioskHealthGrid />
          <VersionDistributionChart />
        </TabsContent>
      </Tabs>

      {/* Store Dialog */}
      <Dialog open={storeDialogOpen} onOpenChange={setStoreDialogOpen}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>
              {editingStore ? "Edit Store" : "Create New Store"}
            </DialogTitle>
            <DialogDescription>
              {editingStore ? "Update store information" : "Add a new store location"}
            </DialogDescription>
          </DialogHeader>
          
          <div className="grid grid-cols-2 gap-4">
            <div className="space-y-2">
              <Label htmlFor="storeNumber">Store Number *</Label>
              <Input
                id="storeNumber"
                value={storeForm.storeNumber}
                onChange={(e) =>
                  setStoreForm({ ...storeForm, storeNumber: e.target.value })
                }
                placeholder="ST001"
              />
            </div>
            
            <div className="space-y-2">
              <Label htmlFor="storeName">Store Name *</Label>
              <Input
                id="storeName"
                value={storeForm.name}
                onChange={(e) =>
                  setStoreForm({ ...storeForm, name: e.target.value })
                }
                placeholder="Main Store"
              />
            </div>
            
            <div className="space-y-2 col-span-2">
              <Label htmlFor="location">Location</Label>
              <Input
                id="location"
                value={storeForm.location}
                onChange={(e) =>
                  setStoreForm({ ...storeForm, location: e.target.value })
                }
                placeholder="Downtown"
              />
            </div>
            
            <div className="space-y-2 col-span-2">
              <Label htmlFor="address">Address</Label>
              <Input
                id="address"
                value={storeForm.address}
                onChange={(e) =>
                  setStoreForm({ ...storeForm, address: e.target.value })
                }
                placeholder="123 Main St"
              />
            </div>
            
            <div className="space-y-2">
              <Label htmlFor="city">City</Label>
              <Input
                id="city"
                value={storeForm.city}
                onChange={(e) =>
                  setStoreForm({ ...storeForm, city: e.target.value })
                }
                placeholder="New York"
              />
            </div>
            
            <div className="space-y-2">
              <Label htmlFor="state">State</Label>
              <Input
                id="state"
                value={storeForm.state}
                onChange={(e) =>
                  setStoreForm({ ...storeForm, state: e.target.value })
                }
                placeholder="NY"
              />
            </div>
            
            <div className="space-y-2">
              <Label htmlFor="zipCode">Zip Code</Label>
              <Input
                id="zipCode"
                value={storeForm.zipCode}
                onChange={(e) =>
                  setStoreForm({ ...storeForm, zipCode: e.target.value })
                }
                placeholder="10001"
              />
            </div>
            
            <div className="space-y-2">
              <Label htmlFor="country">Country</Label>
              <Input
                id="country"
                value={storeForm.country}
                onChange={(e) =>
                  setStoreForm({ ...storeForm, country: e.target.value })
                }
                placeholder="USA"
              />
            </div>
            
            <div className="space-y-2">
              <Label htmlFor="phoneNumber">Phone Number</Label>
              <Input
                id="phoneNumber"
                value={storeForm.phoneNumber}
                onChange={(e) =>
                  setStoreForm({ ...storeForm, phoneNumber: e.target.value })
                }
                placeholder="(555) 123-4567"
              />
            </div>
            
            <div className="space-y-2">
              <Label htmlFor="isActive">Status</Label>
              <Select
                value={storeForm.isActive ? "active" : "inactive"}
                onValueChange={(value) =>
                  setStoreForm({ ...storeForm, isActive: value === "active" })
                }
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="active">Active</SelectItem>
                  <SelectItem value="inactive">Inactive</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
          
          <DialogFooter>
            <Button variant="outline" onClick={() => setStoreDialogOpen(false)}>
              Cancel
            </Button>
            <Button onClick={handleSaveStore}>
              {editingStore ? "Update Store" : "Create Store"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Kiosk Dialog */}
      <Dialog open={kioskDialogOpen} onOpenChange={setKioskDialogOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {editingKiosk ? "Edit Kiosk" : "Create New Kiosk"}
            </DialogTitle>
            <DialogDescription>
              {editingKiosk ? "Update kiosk information" : "Add a new kiosk"}
            </DialogDescription>
          </DialogHeader>
          
          <div className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="kioskNumber">Kiosk Number *</Label>
              <Input
                id="kioskNumber"
                value={kioskForm.kioskNumber}
                onChange={(e) =>
                  setKioskForm({ ...kioskForm, kioskNumber: e.target.value })
                }
                placeholder="K001"
              />
            </div>
            
            <div className="space-y-2">
              <Label htmlFor="kioskName">Kiosk Name *</Label>
              <Input
                id="kioskName"
                value={kioskForm.name}
                onChange={(e) =>
                  setKioskForm({ ...kioskForm, name: e.target.value })
                }
                placeholder="Kiosk 1"
              />
            </div>
            
            <div className="space-y-2">
              <Label htmlFor="storeId">Store *</Label>
              <Select
                value={kioskForm.storeId.toString()}
                onValueChange={(value) =>
                  setKioskForm({ ...kioskForm, storeId: parseInt(value) })
                }
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {stores.map((store) => (
                    <SelectItem key={store.id} value={store.id.toString()}>
                      {store.name} ({store.storeNumber})
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            
            <div className="space-y-2">
              <Label htmlFor="kioskLocation">Location in Store</Label>
              <Input
                id="kioskLocation"
                value={kioskForm.location}
                onChange={(e) =>
                  setKioskForm({ ...kioskForm, location: e.target.value })
                }
                placeholder="Front entrance"
              />
            </div>
            
            <div className="space-y-2">
              <Label htmlFor="deviceType">Device Type</Label>
              <Input
                id="deviceType"
                value={kioskForm.deviceType}
                onChange={(e) =>
                  setKioskForm({ ...kioskForm, deviceType: e.target.value })
                }
                placeholder="Self-service terminal"
              />
            </div>
            
            <div className="space-y-2">
              <Label htmlFor="ipAddress">IP Address</Label>
              <Input
                id="ipAddress"
                value={kioskForm.ipAddress}
                onChange={(e) =>
                  setKioskForm({ ...kioskForm, ipAddress: e.target.value })
                }
                placeholder="192.168.1.100"
              />
            </div>
            
            <div className="space-y-2">
              <Label htmlFor="kioskStatus">Status</Label>
              <Select
                value={kioskForm.isActive ? "active" : "inactive"}
                onValueChange={(value) =>
                  setKioskForm({ ...kioskForm, isActive: value === "active" })
                }
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="active">Active</SelectItem>
                  <SelectItem value="inactive">Inactive</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
          
          <DialogFooter>
            <Button variant="outline" onClick={() => setKioskDialogOpen(false)}>
              Cancel
            </Button>
            <Button onClick={handleSaveKiosk}>
              {editingKiosk ? "Update Kiosk" : "Create Kiosk"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Bulk Upload Dialog */}
      <Dialog open={bulkUploadDialogOpen} onOpenChange={setBulkUploadDialogOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Bulk Upload {bulkUploadType === "stores" ? "Stores" : "Kiosks"}</DialogTitle>
            <DialogDescription>
              Upload a CSV or JSON file to create multiple {bulkUploadType} at once.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4 py-4">
            <div className="flex flex-col gap-2 bg-muted/50 p-3 rounded-lg border">
              <div>
                <p className="text-sm font-medium">Download Template</p>
                <p className="text-xs text-muted-foreground">Get the required format for bulk upload</p>
              </div>
              <div className="flex space-x-2 mt-2">
                <Button variant="outline" size="sm" onClick={() => downloadTemplate(bulkUploadType, "csv")}>
                  <FileSpreadsheet className="h-4 w-4 mr-1.5" />
                  CSV Template
                </Button>
                <Button variant="outline" size="sm" onClick={() => downloadTemplate(bulkUploadType, "json")}>
                  <FileJson className="h-4 w-4 mr-1.5" />
                  JSON Template
                </Button>
              </div>
            </div>

            <div className="grid gap-2">
              <Label htmlFor="file-upload">Select File (.csv, .json)</Label>
              <Input 
                id="file-upload" 
                type="file" 
                accept=".csv,application/json"
                ref={fileInputRef}
                onChange={(e) => setBulkUploadFile(e.target.files?.[0] || null)}
                className="cursor-pointer"
              />
              {bulkUploadFile && (
                <p className="text-sm text-muted-foreground mt-1">
                  Selected: {bulkUploadFile.name} ({(bulkUploadFile.size / 1024).toFixed(1)} KB)
                </p>
              )}
            </div>
          </div>

          <DialogFooter>
            <Button variant="outline" onClick={() => {
              setBulkUploadDialogOpen(false);
              setBulkUploadFile(null);
              if (fileInputRef.current) fileInputRef.current.value = '';
            }} disabled={isUploading}>
              Cancel
            </Button>
            <Button onClick={handleBulkUpload} disabled={!bulkUploadFile || isUploading}>
              {isUploading ? (
                <>
                  <div className="w-4 h-4 mr-2 border-2 border-white/20 border-t-white rounded-full animate-spin"></div>
                  Uploading...
                </>
              ) : (
                <>
                  <Upload className="w-4 h-4 mr-2" />
                  Upload
                </>
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      </div>
    </AdaptiveLayout>
  );
}
