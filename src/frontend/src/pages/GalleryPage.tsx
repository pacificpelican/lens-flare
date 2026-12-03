import React, { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { Photo, PaginatedResponse } from '@shared/types';
import apiClient from '../services/api';
import { PhotoGrid } from '../components/PhotoGrid';
import { CameraModal } from '../components/CameraModal';
import { SearchBar } from '../components/SearchBar';
import { FilterPanel } from '../components/FilterPanel';
import { SettingsDialog } from '../components/SettingsDialog.js';
import { Button } from '../components/Button';
import { Printer, CodeXml } from 'lucide-react';
import { ImageGenerationModal } from '../components/ImageGenerationModal';
import './GalleryPage.css';

type PhotoFilters = {
  search?: string;
  tags?: string[];
  startDate?: string;
  endDate?: string;
  cameraModel?: string;
  iso?: number;
};

function filterParams(filters: PhotoFilters): URLSearchParams {
  const params = new URLSearchParams();
  if (filters.search) params.append('search', filters.search);
  if (filters.startDate) params.append('startDate', filters.startDate);
  if (filters.endDate) params.append('endDate', filters.endDate);
  if (filters.cameraModel) params.append('cameraModel', filters.cameraModel);
  if (filters.iso) params.append('iso', filters.iso.toString());
  filters.tags?.forEach((tag) => params.append('tags', tag));
  return params;
}

export const GalleryPage: React.FC = () => {
  const navigate = useNavigate();
  const { user, logout } = useAuth();
  const [photos, setPhotos] = useState<Photo[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [uploadFiles, setUploadFiles] = useState<File[]>([]);
  const [uploading, setUploading] = useState(false);
  const [isCameraOpen, setIsCameraOpen] = useState(false);
  const [isFilterOpen, setIsFilterOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [activeFilters, setActiveFilters] = useState<PhotoFilters>({});
  const [printing, setPrinting] = useState(false);
  const [printError, setPrintError] = useState<string | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [isGenerateOpen, setIsGenerateOpen] = useState(false);

  useEffect(() => {
    loadPhotos();
  }, [page, activeFilters]);

  const loadPhotos = async () => {
    try {
      setIsLoading(true);
      // Build query string with filters
      const params = filterParams(activeFilters);
      params.append('page', page.toString());
      params.append('perPage', '20');

      const response = await apiClient.get<PaginatedResponse<Photo>>(
        `/api/photos?${params.toString()}`
      );
      setPhotos(response.data);
      setTotalPages(response.pagination.total_pages);
    } catch (error) {
      console.error('Failed to load photos:', error);
    } finally {
      setIsLoading(false);
    }
  };

  const handleSearch = (query: string) => {
    setSearchQuery(query);
    setPage(1);
    setActiveFilters((prev) => ({
      ...prev,
      search: query || undefined,
    }));
  };

  const handleApplyFilters = (filters: any) => {
    setPage(1);
    setActiveFilters({
      search: activeFilters.search,
      ...filters,
    });
  };

  const handleFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files) {
      setUploadFiles(Array.from(e.target.files));
    }
  };

  const handleUpload = async () => {
    if (uploadFiles.length === 0) {
      alert('Please select at least one file');
      return;
    }

    try {
      setUploading(true);
      const formData = new FormData();
      
      // Add all files
      uploadFiles.forEach((file) => {
        formData.append('photo', file);
      });

      const response = await apiClient.post('/api/photos/upload', formData, {
        headers: { 'Content-Type': 'multipart/form-data' },
      });

      // Refresh photos
      setUploadFiles([]);
      setPage(1);
      await loadPhotos();
    } catch (error) {
      console.error('Upload failed:', error);
      alert('Upload failed');
    } finally {
      setUploading(false);
    }
  };

  const handleCameraCapture = async (blob: Blob) => {
    const file = new File([blob], `photo-${Date.now()}.jpg`, { type: 'image/jpeg' });
    
    try {
      setUploading(true);
      const formData = new FormData();
      formData.append('photo', file);
      formData.append('title', `Photo ${new Date().toLocaleString()}`);

      await apiClient.post('/api/photos/upload', formData, {
        headers: { 'Content-Type': 'multipart/form-data' },
      });

      // Refresh photos
      setPage(1);
      await loadPhotos();
    } catch (error) {
      console.error('Camera upload failed:', error);
      alert('Failed to save camera photo');
    } finally {
      setUploading(false);
    }
  };

  const handlePhotoClick = (photoId: string) => {
    navigate(`/photo/${photoId}`);
  };

  const handlePrint = async () => {
    setPrinting(true);
    setPrintError(null);
    try {
      const params = filterParams(activeFilters);
      const response = await apiClient.getPhotoPdf(params);
      const url = URL.createObjectURL(response.blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = response.filename;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (error) {
      console.error('Photo PDF failed:', error);
      setPrintError('Could not create the photo PDF. Please try again.');
    } finally {
      setPrinting(false);
    }
  };

  const handleGenerated = () => {
    if (page === 1) {
      loadPhotos();
    } else {
      setPage(1);
    }
  };

  const handleLogout = async () => {
    try {
      await logout();
      navigate('/login');
    } catch (error) {
      console.error('Logout failed:', error);
    }
  };

  return (
    <div className="gallery-page">
      {/* Header */}
      <header className="gallery-header">
        <div className="gallery-header-content">
          <div className="gallery-title-section">
            <img src="/images/lens-flare-announcement-logo.png" alt="Lens Flare" className="gallery-logo-badge" />
            <h1 className="gallery-title">Lens Flare</h1>
          </div>
          <div className="gallery-header-right">
            <button 
              className="gallery-camera-btn"
              onClick={() => setIsCameraOpen(true)}
              title="Take a photo with camera"
            >
              📷
            </button>
            <button 
              className="gallery-settings-btn"
              onClick={() => setShowSettings(true)}
              title="Settings"
            >
              ⚙️
            </button>
            <div className="gallery-user-info">
              {user && <span className="gallery-user-email" title={user.email}>{user.email}</span>}
            </div>
            <Button variant="secondary" size="sm" onClick={handleLogout}>
              Logout
            </Button>
          </div>
        </div>
      </header>

      {/* Upload Section */}
      <div className="gallery-upload-section">
        <div className="gallery-upload-container">
          <input
            type="file"
            id="photo-input"
            onChange={handleFileSelect}
            accept="image/*,.heic,.heif"
            multiple
            className="gallery-input-hidden"
            disabled={uploading}
          />
          <label htmlFor="photo-input" className="gallery-upload-label">
            {uploadFiles.length > 0 
              ? `${uploadFiles.length} photo${uploadFiles.length === 1 ? '' : 's'} selected`
              : 'Choose photo...'}
          </label>
          <Button onClick={handleUpload} isLoading={uploading} disabled={uploadFiles.length === 0}>
            Upload
          </Button>
        </div>
      </div>

      {/* Search and Filter Section */}
      <div className="gallery-search-section">
        <SearchBar onSearch={handleSearch} placeholder="Search photos..." />
        <button 
          className="gallery-filter-btn"
          onClick={() => setIsFilterOpen(true)}
          title="Open filters"
        >
          🔧 Filters
        </button>
        <button
          className="gallery-print-btn"
          onClick={handlePrint}
          disabled={printing}
          title={printing ? 'Preparing photo PDF' : 'Download photo PDF'}
          aria-label={printing ? 'Preparing photo PDF' : 'Download photo PDF'}
        >
          <Printer size={20} aria-hidden="true" />
        </button>
        <button
          className="gallery-generate-btn"
          onClick={() => setIsGenerateOpen(true)}
          title="Generate an image from a prompt"
          aria-label="Generate an image from a prompt"
        >
          <CodeXml size={20} aria-hidden="true" />
        </button>
      </div>
      {printing && <p className="gallery-print-status" role="status">Preparing photo PDF...</p>}
      {printError && <p className="gallery-print-error" role="alert">{printError}</p>}

      {/* Photo Grid */}
      <PhotoGrid photos={photos} isLoading={isLoading} onPhotoClick={handlePhotoClick} />

      {/* Pagination */}
      {totalPages > 1 && (
        <div className="gallery-pagination">
          <Button
            variant="secondary"
            onClick={() => setPage(Math.max(1, page - 1))}
            disabled={page === 1}
          >
            Previous
          </Button>
          <span className="gallery-page-info">
            Page {page} of {totalPages}
          </span>
          <Button
            variant="secondary"
            onClick={() => setPage(Math.min(totalPages, page + 1))}
            disabled={page === totalPages}
          >
            Next
          </Button>
        </div>
      )}

      {/* Image Generation Modal */}
      <ImageGenerationModal
        isOpen={isGenerateOpen}
        onClose={() => setIsGenerateOpen(false)}
        onGenerated={handleGenerated}
      />

      {/* Camera Modal */}
      <CameraModal 
        isOpen={isCameraOpen}
        onClose={() => setIsCameraOpen(false)}
        onCapture={handleCameraCapture}
      />

      {/* Filter Panel */}
      <FilterPanel 
        isOpen={isFilterOpen}
        onClose={() => setIsFilterOpen(false)}
        onApplyFilters={handleApplyFilters}
      />

      {/* Settings Dialog */}
      <SettingsDialog 
        isOpen={showSettings}
        onClose={() => setShowSettings(false)}
      />
    </div>
  );
};
